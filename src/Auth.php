<?php
declare(strict_types=1);
namespace InkLists;

use PDO;

/**
 * People, invites and signed-in devices. A browser holds its device token in an HttpOnly cookie and an
 * app sends the same kind of token as a Bearer header. Only hashes of tokens are stored.
 */
final class Auth
{
    private const DAY = 86_400_000;
    private const HOUR = 3_600_000; // how long an emailed link or code works
    private const INVITE_LIFE = 7 * self::DAY;
    private const DEVICE_IDLE = 400 * self::DAY;
    private const WINDOW = 15 * 60_000;
    private const MAX_PER_NAME = 100; // from all addresses together: low enough to stop guessing, too high for one address to lock someone out
    private const MAX_PER_ADDRESS = 30;
    private const MAX_FORGOT = 10; // from one address, in the same 15 minutes
    private const MAX_MAILS = 3; // to one person, in an hour
    private const MAX_MAILS_A_DAY = 60; // to all together: a mailbox that sends too many gets blocked
    private const MAX_CODES = 5; // wrong ones, for one address
    private const COST = ['memory_cost' => 19456, 'time_cost' => 2, 'threads' => 1];

    public function __construct(private readonly PDO $pdo) {}

    /** Finds a person by nameKey. Older releases saved the curly apostrophe that phones type. */
    public const BY_NAME = "replace(name_key, '’', '''') = ?";

    public static function nameKey(string $name): string
    {
        return mb_strtolower(trim((string)preg_replace('/\s+/u', ' ', str_replace('’', "'", $name))));
    }

    /** @param ?array $by who invites them; nobody on the server itself. Only an admin can bring back someone who was removed, with the lists only they could see. */
    public function addPerson(string $name, bool $admin = false, ?array $by = null): array
    {
        $name = trim($name);
        if ($name === '' || mb_strlen($name) > 40 || preg_match('/\p{C}/u', $name)) {
            throw new HttpError(422, 'bad_name', 'Use a username of 1 to 40 characters.');
        }
        return Db::write($this->pdo, fn(): array => $this->add($name, $admin, $by)); // all of it or nothing: no name without a link
    }

    private function add(string $name, bool $admin, ?array $by): array
    {
        $limited = $by !== null && !$by['is_admin'];
        if ($has = Db::row($this->pdo, 'SELECT id, name FROM people WHERE ' . self::BY_NAME, [self::nameKey($name)])) {
            // Someone who is not an admin cannot open the people list, so this is how they get back a link they lost.
            if ($limited && Db::row($this->pdo, 'SELECT 1 FROM invites WHERE person_id = ? AND made_by = ?', [$has['id'], $by['id']])) {
                return ['id' => $has['id'], 'name' => $has['name'], 'invite' => $this->newInvite($has['id'], $by)];
            }
            throw new HttpError(409, 'name_taken', 'Someone already has that username.');
        }
        // Someone who was removed and is invited again gets the lists that only they could see back.
        foreach (Db::all($this->pdo, 'SELECT id, name FROM people WHERE active = 0 ORDER BY created_at DESC') as $was) {
            if (self::nameKey($was['name']) === self::nameKey($name)) {
                if ($limited) {
                    throw new HttpError(409, 'was_removed', 'Someone with that username was removed. Only the person who runs InkLists can invite them again. If this is someone else, use a different username.');
                }
                Db::run($this->pdo, 'UPDATE people SET active = 1, name = ?, name_key = ?, is_admin = ?, can_invite = 0 WHERE id = ? AND active = 0',
                    [$name, self::nameKey($name), (int)$admin, $was['id']]);
                Sharing::peopleChanged($this->pdo, $was['id']);
                return ['id' => $was['id'], 'name' => $name, 'invite' => $this->newInvite($was['id'], $by)];
            }
        }
        $id = Db::id('p');
        Db::run($this->pdo, 'INSERT INTO people(id, name, name_key, is_admin, created_at) VALUES (?,?,?,?,?)',
            [$id, $name, self::nameKey($name), (int)$admin, Db::nowMs()]);
        return ['id' => $id, 'name' => $name, 'invite' => $this->newInvite($id, $by)];
    }

    /** A new invite replaces any earlier unused one. Used for a first sign-in and for a forgotten password. */
    public function invite(string $personId, ?array $by = null): string
    {
        return Db::write($this->pdo, fn(): string => $this->newInvite($personId, $by));
    }

    /** Only inside Db::write: nobody can join or be removed between the questions and the link. */
    private function newInvite(string $personId, ?array $by): string
    {
        $person = Db::row($this->pdo, 'SELECT password_hash FROM people WHERE id = ? AND active = 1', [$personId])
            ?? throw new HttpError(404, 'no_person', 'That person was not found.');
        if ($by !== null) {
            $may = Db::row($this->pdo, 'SELECT is_admin, can_invite FROM people WHERE id = ? AND active = 1', [$by['id']]);
            if (!$may || !$may['can_invite']) {
                self::requireAdmin($may ?? ['is_admin' => false]);
            }
            if (!$may['is_admin'] && ($person['password_hash'] !== null || Db::row($this->pdo, 'SELECT 1 FROM invites WHERE person_id = ? AND made_by IS NOT ?', [$personId, $by['id']]))) {
                throw new HttpError(409, 'name_taken', 'Someone already has that username.');
            }
        }
        $token = bin2hex(random_bytes(24));
        Db::run($this->pdo, 'DELETE FROM invites WHERE person_id = ?', [$personId]);
        Db::run($this->pdo, 'INSERT INTO invites(token_hash, person_id, expires_at, made_by) VALUES (?,?,?,?)',
            [hash('sha256', $token), $personId, Db::nowMs() + self::INVITE_LIFE, $by['id'] ?? null]);
        return $token;
    }

    /** Whose invite it is, and whether it is for a new password: that person had one before. */
    public function checkInvite(string $token): array
    {
        $p = $this->openInvite($token);
        return ['name' => $p['name'], 'reset' => (bool)$p['joined']];
    }

    private function openInvite(string $token): array
    {
        return Db::row($this->pdo,
            'SELECT i.token_hash, p.id, p.name, p.is_admin, p.can_invite, p.password_hash IS NOT NULL joined FROM invites i JOIN people p ON p.id = i.person_id
             WHERE i.token_hash = ? AND i.used_at IS NULL AND i.expires_at > ? AND p.active = 1',
            [hash('sha256', $token), Db::nowMs()])
            ?? throw new HttpError(410, 'invite_expired', 'This link was already used or has expired. If you already chose a password, sign in with it. Otherwise, ask for a new link.');
    }

    /** Sets the password, signs out that person's other devices and signs this one in. */
    public function acceptInvite(string $token, string $password, string $kind, string $label): array
    {
        $this->openInvite($token);
        if (mb_strlen($password) < 8 || strlen($password) > 200) {
            throw new HttpError(422, 'bad_password', strlen($password) > 200 ? 'That password is too long.' : 'Use a password of at least 8 characters.');
        }
        $hash = password_hash($password, PASSWORD_ARGON2ID, self::COST);
        return Db::write($this->pdo, function () use ($token, $hash, $kind, $label): array {
            $person = $this->openInvite($token);
            $now = Db::nowMs();
            Db::run($this->pdo, 'UPDATE invites SET used_at = ? WHERE token_hash = ?', [$now, $person['token_hash']]);
            Db::run($this->pdo, 'DELETE FROM invites WHERE person_id = ? AND token_hash <> ?', [$person['id'], $person['token_hash']]); // an older link must not undo this
            Db::run($this->pdo, 'UPDATE people SET password_hash = ? WHERE id = ?', [$hash, $person['id']]);
            Db::run($this->pdo, 'UPDATE devices SET revoked_at = ? WHERE person_id = ? AND revoked_at IS NULL', [$now, $person['id']]);
            return $this->newDevice($person, $kind, $label);
        });
    }

    /** One home has a whole /64 of IPv6 addresses, so those count as one. */
    private static function home(string $address): string
    {
        $ip = (string)@inet_pton($address);
        if (str_starts_with($ip, str_repeat("\0", 10) . "\xff\xff")) {
            $address = (string)inet_ntop(substr($ip, 12)); // an IPv4 address in IPv6 form
        } elseif (strlen($ip) === 16) {
            $address = bin2hex(substr($ip, 0, 8));
        }
        return $address;
    }

    /** Counts a try at each of these, or refuses it. @param array<string, array{int, int}> $limits what is tried => how often, in how many ms */
    private function attempt(array $limits, string $wait = '15 minutes'): void
    {
        Db::write($this->pdo, function () use ($limits, $wait): void {
            $now = Db::nowMs();
            Db::run($this->pdo, 'DELETE FROM login_attempts WHERE at < ?', [$now - self::DAY]);
            foreach ($limits as $k => [$max, $window]) {
                $k = hash('sha256', $k);
                if (Db::row($this->pdo, 'SELECT count(*) n FROM login_attempts WHERE key = ? AND at >= ?', [$k, $now - $window])['n'] >= $max) {
                    throw new HttpError(429, 'too_many_attempts', "Too many tries. Wait {$wait} and try again.");
                }
                Db::run($this->pdo, 'INSERT INTO login_attempts(key, at) VALUES (?,?)', [$k, $now]);
            }
        });
    }

    public function login(string $name, string $password, string $kind, string $label, string $address): array
    {
        $key = self::nameKey($name);
        // The attempt is counted before the password is checked, so parallel guesses cannot slip past.
        $this->attempt(["name:{$key}" => [self::MAX_PER_NAME, self::WINDOW], 'addr:' . self::home($address) => [self::MAX_PER_ADDRESS, self::WINDOW]]);
        $person = Db::row($this->pdo, 'SELECT * FROM people WHERE ' . self::BY_NAME . ' AND active = 1', [$key]);
        $wrong = new HttpError(401, 'wrong_login', 'That username and password do not match. Check how you typed both.');
        if (($person['password_hash'] ?? null) === null || strlen($password) > 200) {
            password_hash('x', PASSWORD_ARGON2ID, self::COST); // same wait as a real check, so names cannot be probed
            throw $wrong;
        }
        if (!password_verify($password, $person['password_hash'])) {
            throw $wrong;
        }
        return Db::write($this->pdo, function () use ($person, $key, $kind, $label, $wrong): array {
            // Read again under the lock: the password may have been reset while this one was being checked.
            $current = Db::row($this->pdo, 'SELECT * FROM people WHERE id = ? AND active = 1', [$person['id']]);
            if (!$current || $current['password_hash'] !== $person['password_hash']) {
                throw $wrong;
            }
            Db::run($this->pdo, 'DELETE FROM login_attempts WHERE key = ?', [hash('sha256', "name:{$key}")]);
            return $this->newDevice($current, $kind, $label);
        });
    }

    // ---- A forgotten password, and the address its link goes to ----

    /** Counts someone asking for a link. The same for every name: what follows from the name comes after the answer, in sendReset. */
    public function forgot(string $address): void
    {
        $this->attempt(['forgot:' . self::home($address) => [self::MAX_FORGOT, self::WINDOW]]);
    }

    /** Emails a link if this person has an address. Only after the answer was sent: how long this takes shows who has one. */
    public function sendReset(string $name, Mail $mail): void
    {
        $find = fn(): ?array => Db::row($this->pdo, 'SELECT id, name, email FROM people WHERE ' . self::BY_NAME . ' AND active = 1 AND password_hash IS NOT NULL AND email IS NOT NULL', [self::nameKey($name)]);
        if (!$p = $find()) {
            return;
        }
        $this->mayMail($p['id']);
        $token = bin2hex(random_bytes(24));
        $p = Db::write($this->pdo, function () use ($find, $token): ?array {
            if ($p = $find()) { // it may have been changed since
                $now = Db::nowMs();
                Db::run($this->pdo, 'INSERT INTO invites(token_hash, person_id, expires_at, emailed_at) VALUES (?,?,?,?)', [hash('sha256', $token), $p['id'], $now + self::HOUR, $now]);
            }
            return $p;
        });
        if ($p) {
            $mail->send($p['email'], 'Reset your InkLists password', "Hello {$p['name']},\n\nSomeone asked to reset your InkLists password. To choose a new one, open this link. It works once, for 1 hour:\n\n{$mail->link($token)}\n\nThis signs out your other devices.\n\nIf you did not ask for this, ignore this email. Your password stays the same.\n");
        }
    }

    private function mayMail(string $personId): void
    {
        $this->attempt(["mail:{$personId}" => [self::MAX_MAILS, self::HOUR], 'mail' => [self::MAX_MAILS_A_DAY, self::DAY]], 'an hour or more');
    }

    /** Your own address, and one that still waits for its code. */
    public function email(array $me): array
    {
        return ['email' => Db::row($this->pdo, 'SELECT email FROM people WHERE id = ?', [$me['id']])['email'],
            'waiting' => Db::row($this->pdo, 'SELECT email FROM email_checks WHERE person_id = ? AND expires_at > ? AND tries < ?', [$me['id'], Db::nowMs(), self::MAX_CODES])['email'] ?? null];
    }

    /** Sends a code to a new address, which is not used until that code comes back. Until then the old one stays. */
    public function changeEmail(array $me, string $email, string $password, Mail $mail): void
    {
        $email = trim($email);
        if (!Mail::isAddress($email)) {
            throw new HttpError(422, 'bad_email', 'That does not look like an email address.');
        }
        $this->attempt(["password:{$me['id']}" => [self::MAX_FORGOT, self::WINDOW]]);
        $hash = Db::row($this->pdo, 'SELECT password_hash FROM people WHERE id = ?', [$me['id']])['password_hash'];
        if ($hash === null || strlen($password) > 200 || !password_verify($password, $hash)) {
            throw new HttpError(403, 'wrong_password', 'That is not your InkLists password.');
        }
        $this->mayMail($me['id']);
        $code = sprintf('%06d', random_int(0, 999_999));
        $codeHash = password_hash($code, PASSWORD_ARGON2ID, self::COST);
        Db::run($this->pdo, 'INSERT OR REPLACE INTO email_checks(person_id, email, code_hash, expires_at) VALUES (?,?,?,?)',
            [$me['id'], $email, $codeHash, Db::nowMs() + self::HOUR]);
        try {
            $mail->send($email, 'Your InkLists code', "Hello {$me['name']},\n\nTo use this address for InkLists, type this code in InkLists. It works for 1 hour:\n\n{$code}\n\nIf you did not ask for this, ignore this email.\n");
        } catch (\RuntimeException $e) {
            error_log('inklists mail: ' . $e->getMessage());
            if ($e->getCode() === Mail::MAYBE_SENT) {
                return; // it may still arrive, and then its code has to work
            }
            Db::run($this->pdo, 'DELETE FROM email_checks WHERE person_id = ? AND code_hash = ?', [$me['id'], $codeHash]); // not that of a later try
            throw new HttpError(502, 'not_sent', 'The email could not be sent. Check the address, or try again later.');
        }
    }

    public function confirmEmail(array $me, string $code): string
    {
        // Counted before it is checked, so that many at once are no extra tries.
        $check = Db::row($this->pdo, 'UPDATE email_checks SET tries = tries + 1 WHERE person_id = ? AND expires_at > ? AND tries < ? RETURNING email, code_hash', [$me['id'], Db::nowMs(), self::MAX_CODES])
            ?? throw new HttpError(410, 'code_expired', 'That code no longer works. Add the address again to get a new one.');
        if (!password_verify((string)preg_replace('/\s+/', '', $code), $check['code_hash'])) {
            throw new HttpError(422, 'wrong_code', 'That is not the code in the email. Check it and try again.');
        }
        Db::write($this->pdo, function () use ($me, $check): void {
            if (Db::run($this->pdo, 'DELETE FROM email_checks WHERE person_id = ? AND code_hash = ?', [$me['id'], $check['code_hash']]) !== 1) {
                throw new HttpError(410, 'code_expired', 'That code no longer works. Add the address again to get a new one.');
            }
            $this->setEmail($me['id'], $check['email']);
        });
        return $check['email'];
    }

    public function removeEmail(array $me): void
    {
        Db::write($this->pdo, function () use ($me): void {
            Db::run($this->pdo, 'DELETE FROM email_checks WHERE person_id = ?', [$me['id']]);
            $this->setEmail($me['id'], null);
        });
    }

    /** Links already sent to the address from before stop working. */
    private function setEmail(string $personId, ?string $email): void
    {
        Db::run($this->pdo, 'UPDATE people SET email = ? WHERE id = ? AND active = 1', [$email, $personId]);
        Db::run($this->pdo, 'DELETE FROM invites WHERE person_id = ? AND emailed_at IS NOT NULL AND used_at IS NULL', [$personId]);
    }

    private function newDevice(array $person, string $kind, string $label): array
    {
        $token = bin2hex(random_bytes(32));
        $label = mb_substr(trim((string)preg_replace('/\p{C}+/u', ' ', $label)), 0, 60);
        $now = Db::nowMs();
        Db::run($this->pdo, 'INSERT INTO devices VALUES (?,?,?,?,?,?,?,NULL)', [Db::id('d'), $person['id'],
            hash('sha256', $token), $kind, $label === '' ? 'Unnamed device' : $label, $now, $now]);
        return ['token' => $token, 'person' => self::publicPerson($person)];
    }

    private static function publicPerson(array $p): array
    {
        return ['id' => $p['id'], 'name' => $p['name'], 'is_admin' => (bool)$p['is_admin'], 'can_invite' => $p['is_admin'] || $p['can_invite']];
    }

    /** Who is asking. 'refresh' is true about once an hour: time to renew the cookie. */
    public function authenticate(string $token): array
    {
        $now = Db::nowMs();
        $row = Db::row($this->pdo,
            'SELECT p.id, p.name, p.is_admin, p.can_invite, d.id device_id, d.last_seen_at FROM devices d JOIN people p ON p.id = d.person_id
             WHERE d.token_hash = ? AND d.revoked_at IS NULL AND p.active = 1 AND d.last_seen_at > ?',
            [hash('sha256', $token), $now - self::DEVICE_IDLE])
            ?? throw new HttpError(401, 'signed_out', 'Sign in to see your lists.');
        $refresh = $now - $row['last_seen_at'] > 3_600_000;
        if ($refresh) {
            Db::run($this->pdo, 'UPDATE devices SET last_seen_at = ? WHERE id = ?', [$now, $row['device_id']]);
        }
        return self::publicPerson($row) + ['device_id' => $row['device_id'], 'refresh' => $refresh];
    }

    public function people(array $me): array
    {
        self::requireAdmin($me);
        return array_map(static fn(array $p): array => self::publicPerson($p) + ['joined' => $p['password_hash'] !== null, 'has_email' => $p['email'] !== null],
            Db::all($this->pdo, 'SELECT * FROM people WHERE active = 1 ORDER BY created_at, id'));
    }

    /** Lets someone who is not an admin invite new people, or stops that. */
    public function setCanInvite(array $me, string $personId, mixed $on): void
    {
        self::requireAdmin($me);
        if (!is_bool($on)) {
            throw new HttpError(422, 'missing', 'on is missing.');
        }
        if (Db::run($this->pdo, 'UPDATE people SET can_invite = ? WHERE id = ? AND active = 1', [(int)$on, $personId]) !== 1) {
            throw new HttpError(404, 'no_person', 'That person was not found.');
        }
    }

    public function removePerson(array $me, string $personId): void
    {
        self::requireAdmin($me);
        if ($personId === $me['id']) {
            throw new HttpError(422, 'not_yourself', 'You cannot remove yourself.');
        }
        Db::write($this->pdo, function () use ($personId): void {
            // The row stays, because lists and items refer to it. Its name is freed for reuse.
            if (Db::run($this->pdo, 'UPDATE people SET active = 0, password_hash = NULL, email = NULL, name_key = id WHERE id = ? AND active = 1', [$personId]) !== 1) {
                throw new HttpError(404, 'no_person', 'That person was not found.');
            }
            Db::run($this->pdo, 'UPDATE devices SET revoked_at = ? WHERE person_id = ? AND revoked_at IS NULL', [Db::nowMs(), $personId]);
            Db::run($this->pdo, 'DELETE FROM email_checks WHERE person_id = ?', [$personId]);
            Db::run($this->pdo, 'DELETE FROM invites WHERE person_id = ? OR (made_by = ? AND used_at IS NULL)', [$personId, $personId]); // or they could come back with a link they kept
            Sharing::peopleChanged($this->pdo, $personId);
            // Only their own lists come back if they are invited again. Others would have to choose them anew.
            Db::run($this->pdo, 'DELETE FROM list_people WHERE person_id = ? AND list_id NOT IN (SELECT id FROM lists WHERE created_by = ?)', [$personId, $personId]);
        });
    }

    /** Your own devices, or everyone's for an admin. */
    public function devices(array $me): array
    {
        $rows = Db::all($this->pdo,
            'SELECT d.id, d.label, d.kind, d.last_seen_at, p.name person FROM devices d JOIN people p ON p.id = d.person_id
             WHERE d.revoked_at IS NULL AND d.last_seen_at > ? AND (? = 1 OR p.id = ?) ORDER BY p.created_at, d.created_at',
            [Db::nowMs() - self::DEVICE_IDLE, (int)$me['is_admin'], $me['id']]);
        return array_map(static fn(array $d): array => $d + ['this_device' => $d['id'] === $me['device_id']], $rows);
    }

    public function revoke(array $me, string $deviceId): void
    {
        $n = Db::run($this->pdo, 'UPDATE devices SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL AND (? = 1 OR person_id = ?)',
            [Db::nowMs(), $deviceId, (int)$me['is_admin'], $me['id']]);
        if ($n !== 1) {
            throw new HttpError(404, 'no_device', 'That device was not found.');
        }
    }

    /** Invites someone new. Only an admin can bring back someone who was removed. */
    public function inviteNew(array $me, string $name): array
    {
        if (!$me['can_invite']) {
            self::requireAdmin($me);
        }
        return $this->addPerson($name, by: $me);
    }

    public static function requireAdmin(array $me): void
    {
        if (!$me['is_admin']) {
            throw new HttpError(403, 'admin_only', 'Only the person who runs InkLists can do that.');
        }
    }
}
