<?php
declare(strict_types=1);
/**
 * Runs on the server as the inklists user. INKLISTS_DB names the database,
 * INKLISTS_SITE the address used in invite links.
 *   migrate                          create or upgrade the database
 *   add-person NAME [--admin]        add someone and print their invite link
 *   invite NAME                      a new invite link (also for a forgotten password)
 *   people                           list people
 *   nightly PRIVATE_DIR OFFSITE_DIR  make tonight's copies, then drop items removed over 30 days ago
 *   copy FILE                        one full copy, now
 *   restore COPY                     make a new database from a copy; everyone has to sign in again
 *   mail-setup HOST ADDRESS          let InkLists send email from this mailbox; its password is read from the input
 *   mail-test ADDRESS                send one email there, to see that it arrives
 *   mail-off                         forget the mailbox: no more email
 *   version                          prints "current" if this release can open the database as it is
 */
namespace InkLists;

if (PHP_SAPI !== 'cli') {
    exit(1);
}
require dirname(__DIR__) . '/src/bootstrap.php';

$args = array_slice($argv, 1);
$command = array_shift($args) ?? '';
$database = (string)getenv('INKLISTS_DB');
$site = getenv('INKLISTS_SITE') ?: 'http://localhost';
$link = static fn(string $token): string => "{$site}/#invite={$token}";
try {
    if ($database === '') {
        throw new \RuntimeException('Set INKLISTS_DB');
    }
    $need = static fn(int $i): string => $args[$i] ?? throw new \RuntimeException('Something is missing; see the top of bin/admin.php');
    $out = match ($command) {
        'migrate' => Db::migrate($database),
        'add-person' => (static function () use ($database, $need, $args, $link): string {
            $p = (new Auth(Db::open($database)))->addPerson($need(0), in_array('--admin', $args, true));
            return "{$p['name']}: " . $link($p['invite']);
        })(),
        'invite' => (static function () use ($database, $need, $link): string {
            $pdo = Db::open($database);
            $p = Db::row($pdo, 'SELECT id, name FROM people WHERE ' . Auth::BY_NAME . ' AND active = 1', [Auth::nameKey($need(0))])
                ?? throw new \RuntimeException('Nobody has that username');
            return "{$p['name']}: " . $link((new Auth($pdo))->invite($p['id']));
        })(),
        'people' => Db::all(Db::open($database), 'SELECT name, is_admin, password_hash IS NOT NULL joined FROM people WHERE active = 1 ORDER BY created_at'),
        'nightly' => (static function () use ($database, $need): array {
            $copies = Snapshot::nightly($database, $need(0), $need(1));
            return $copies + ['purged' => (new Sync(Db::open($database)))->purge()];
        })(),
        'copy' => Snapshot::take($database, $need(0), false),
        'mail-setup' => (static function () use ($database, $need, $site): string {
            Mail::setUp($database, $need(0), $need(1), rtrim((string)fgets(STDIN), "\r\n"), $site);
            return 'The mailbox works. InkLists can send email now. Nothing was sent yet.';
        })(),
        'mail-test' => (static function () use ($database, $need): string {
            $mail = Mail::open($database) ?? throw new \RuntimeException('Run mail-setup first');
            Mail::isAddress($need(0)) || throw new \RuntimeException('That does not look like an email address');
            $mail->send($need(0), 'InkLists can send email', "This is a test from InkLists. It works.\n");
            return 'Sent. If it does not arrive, look in the spam folder.';
        })(),
        'mail-off' => (static function () use ($database): string { Mail::turnOff($database); return 'InkLists sends no more email.'; })(),
        'version' => (static function () use ($database): string { Db::open($database); return 'current'; })(),
        'restore' => Snapshot::restore($need(0), $database),
        default => throw new \RuntimeException('Unknown command; see the top of bin/admin.php'),
    };
    echo is_string($out) ? $out : json_encode($out, JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE), "\n";
} catch (\Throwable $e) {
    fwrite(STDERR, 'inklists: ' . $e->getMessage() . "\n");
    exit(1);
}
