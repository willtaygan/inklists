<?php
declare(strict_types=1);
namespace InkLists;

use PDO;

/**
 * The merge. A phone sends small changes, each naming one list or item and the fields it sets, and gets
 * back every row that changed since its cursor. The server decides; phones show what it returns.
 *
 * Fields merge separately, so a rename and a tick of the same item both survive. For one field, an
 * incoming change wins if any of these holds:
 *   1. the same device wrote the current value (a device's own changes arrive in order);
 *   2. the phone had already been sent the current value when the edit was made (base >= field rev),
 *      so the person was knowingly changing it;
 *   3. it was made later. "When" is the server's clock minus how long ago the phone says the edit was
 *      made, so a phone set to the wrong time neither wins nor loses because of it, unless its clock is
 *      corrected between the edit and the send (docs/API.md, Limit).
 */
final class Sync
{
    public const MAX_OPS = 200;
    public const KEEP_REMOVED_MS = 30 * 86_400_000;
    private const FIELDS = ['list' => ['name', 'archived'], 'item' => ['text', 'done', 'deleted']];
    private const MAX_TEXT = ['name' => 80, 'text' => 500];
    /** The lists a person may see. src/Sharing.php changes who that is. */
    public const VISIBLE = "(l.audience = 'everyone' OR EXISTS (SELECT 1 FROM list_people v WHERE v.list_id = l.id AND v.person_id = ?))";

    /** In a word, for the top of the list: 'everyone', 'chosen', or 'me' when nobody else sees it. */
    private const SHARED = "CASE WHEN l.audience = 'everyone' THEN 'everyone' WHEN (SELECT count(*) FROM list_people v
        JOIN people p ON p.id = v.person_id WHERE v.list_id = l.id AND p.active = 1) > 1 THEN 'chosen' ELSE 'me' END";

    /** When a removal reached the server. The phone may have made it weeks before, and people get 30 days from here. */
    private const REMOVED_AT = 'max(i.deleted_at, coalesce((SELECT a.at FROM applied_ops a WHERE a.op_id = i.deleted_op), 0))';

    /** @param ?\Closure(): int $clock for tests */
    public function __construct(private readonly PDO $pdo, private readonly ?\Closure $clock = null) {}

    private function now(): int
    {
        return $this->clock ? ($this->clock)() : Db::nowMs();
    }

    public function sync(array $me, array $in): array
    {
        $cursor = $in['cursor'] ?? 0;
        $epoch = $in['epoch'] ?? '';
        $ops = $in['ops'] ?? [];
        if (!is_int($cursor) || $cursor < 0 || !is_string($epoch) || !is_array($ops) || !array_is_list($ops) || count($ops) > self::MAX_OPS) {
            throw new HttpError(422, 'bad_sync', 'cursor must be a whole number and ops a list of at most ' . self::MAX_OPS);
        }
        if ($ops === []) {
            $this->pdo->exec('BEGIN'); // one consistent read
            try {
                return $this->changes($me, $cursor, $epoch, []);
            } finally {
                $this->pdo->exec('COMMIT');
            }
        }
        $phoneNow = $in['now'] ?? null;
        if (!is_int($phoneNow)) {
            throw new HttpError(422, 'bad_sync', 'now must be the phone clock in milliseconds');
        }
        return Db::write($this->pdo, function () use ($me, $ops, $cursor, $epoch, $phoneNow): array {
            // Revisions from before a restore mean nothing here, so those edits are judged by time alone.
            $sameEpoch = $epoch === Db::row($this->pdo, 'SELECT epoch FROM counter')['epoch'];
            $results = [];
            foreach ($ops as $op) {
                $id = is_array($op) && is_string($op['id'] ?? null) ? $op['id'] : null;
                try {
                    $results[] = ['id' => $id, 'status' => $this->once($me, is_array($op) ? $op : [], $phoneNow, $sameEpoch)];
                } catch (HttpError $e) {
                    // One bad change must not block the ones behind it. The phone drops it.
                    $results[] = ['id' => $id, 'status' => 'rejected', 'error' => $e->error];
                }
            }
            return $this->changes($me, $cursor, $epoch, $results);
        });
    }

    private static function requireId(mixed $id): string
    {
        if (!is_string($id) || !preg_match('/^[A-Za-z0-9_-]{8,64}$/D', $id)) {
            throw new HttpError(422, 'bad_id', 'Ids are 8 to 64 letters, digits, - or _');
        }
        return $id;
    }

    private function once(array $me, array $op, int $phoneNow, bool $sameEpoch): string
    {
        $opId = self::requireId($op['id'] ?? null);
        $seen = Db::row($this->pdo, 'SELECT status FROM applied_ops WHERE op_id = ?', [$opId]);
        if ($seen) {
            return $seen['status'];
        }
        $status = $this->apply($me, $op, $opId, $phoneNow, $sameEpoch);
        Db::run($this->pdo, 'INSERT INTO applied_ops VALUES (?,?,?,?)', [$opId, $me['device_id'], $status, $this->now()]);
        return $status;
    }

    private function apply(array $me, array $op, string $opId, int $phoneNow, bool $sameEpoch): string
    {
        $type = $op['type'] ?? null;
        if (!is_string($type) || !isset(self::FIELDS[$type])) {
            throw new HttpError(422, 'bad_type', 'type must be list or item');
        }
        $target = self::requireId($op['target'] ?? null);
        $madeAt = $op['made_at'] ?? null;
        $base = $op['base'] ?? 0;
        $set = $op['set'] ?? null;
        if (!is_int($madeAt) || !is_int($base) || !is_array($set) || $set === []) {
            throw new HttpError(422, 'bad_change', 'A change needs made_at, base and set');
        }
        foreach ($set as $field => $value) {
            $set[$field] = self::cleanValue($type, (string)$field, $value);
        }
        $base = $sameEpoch ? $base : 0;
        $at = max(0, $this->now() - max(0, $phoneNow - $madeAt));
        $edit = ['op' => $opId, 'at' => $at, 'dev' => $me['device_id'], 'by' => $me['id']];

        $row = Db::row($this->pdo, "SELECT * FROM {$type}s WHERE id = ?", [$target]);
        $create = ($op['create'] ?? false) === true;
        if (!$row) {
            // Without create: removed for good long ago, so there is nothing to change.
            return $create ? $this->create($me, $type, $target, $op, $set, $edit) : 'gone';
        }
        if (!$this->canSee($me, $type === 'list' ? $row['id'] : $row['list_id'])) {
            return 'gone'; // the same answer as for something that is not there
        }
        if ($create) {
            return 'exists';
        }
        // "Clear ticked": only if it is still ticked here.
        $clearing = $type === 'item' && ($op['only_if_done'] ?? false) === true;
        if ($clearing && !$row['done']) {
            return 'skipped';
        }
        // Undo: only if the change being undone is still the last one to that field.
        $undoes = $op['undoes'] ?? null;
        $won = [];
        foreach ($set as $field => $value) {
            if ($undoes !== null && $row["{$field}_op"] !== $undoes) {
                continue;
            }
            if ($edit['dev'] === $row["{$field}_dev"] || $base >= $row["{$field}_rev"] || $at >= $row["{$field}_at"]) {
                $won[$field] = $value;
            }
        }
        // Unticking something that someone cleared before this phone knew, or undoing a tick: they still want it.
        if ($type === 'item' && ($won['done'] ?? null) === 0 && $row['deleted'] && $row['cleared']
            && ($undoes !== null || $base < $row['deleted_rev']) && $edit['dev'] !== $row['deleted_dev'] && !isset($won['deleted'])) {
            $won['deleted'] = 0;
        }
        if ($won === []) {
            return $undoes !== null ? 'skipped' : 'newer_kept';
        }
        $this->store($type, $row, $won, $edit, $clearing);
        return 'applied';
    }

    private static function cleanValue(string $type, string $field, mixed $value): string|int
    {
        if (!in_array($field, self::FIELDS[$type], true)) {
            throw new HttpError(422, 'bad_field', "A {$type} has no field like that");
        }
        if (!isset(self::MAX_TEXT[$field])) {
            return is_bool($value) ? (int)$value : throw new HttpError(422, 'bad_value', "{$field} must be true or false");
        }
        if (!is_string($value)) {
            throw new HttpError(422, 'bad_value', "{$field} must be text");
        }
        $value = trim((string)preg_replace('/[\p{Cc}\s]+/u', ' ', $value));
        if ($value === '' || mb_strlen($value) > self::MAX_TEXT[$field]) {
            throw new HttpError(422, 'bad_value', "{$field} must be 1 to " . self::MAX_TEXT[$field] . ' characters');
        }
        return $value;
    }

    public static function nextRev(PDO $pdo): int
    {
        return Db::row($pdo, 'UPDATE counter SET rev = rev + 1 RETURNING rev')['rev'];
    }

    private function create(array $me, string $type, string $id, array $op, array $set, array $edit): string
    {
        $main = $type === 'list' ? 'name' : 'text';
        if (!isset($set[$main])) {
            throw new HttpError(422, 'bad_change', "A new {$type} needs {$main}");
        }
        $owner = [];
        if ($type === 'item') {
            $listId = self::requireId($op['list'] ?? null);
            if (!$this->canSee($me, $listId)) {
                return 'gone';
            }
            $owner = ['list_id' => $listId, 'changed_by' => $me['id']];
        }
        $rev = self::nextRev($this->pdo);
        $row = ['id' => $id, 'created_by' => $me['id'], 'created_at' => $edit['at'], 'rev' => $rev] + $owner;
        if ($type === 'list') {
            $row['audience'] = 'chosen'; // only its maker, until they share it
        }
        foreach (self::FIELDS[$type] as $field) {
            $row += [$field => $set[$field] ?? 0, "{$field}_at" => $edit['at'], "{$field}_rev" => $rev,
                "{$field}_op" => $edit['op'], "{$field}_dev" => $edit['dev']];
        }
        Db::run($this->pdo, "INSERT INTO {$type}s (" . implode(',', array_keys($row)) . ') VALUES ('
            . implode(',', array_fill(0, count($row), '?')) . ')', $row);
        if ($type === 'list') {
            Db::run($this->pdo, 'INSERT INTO list_people VALUES (?,?)', [$id, $me['id']]);
        }
        return 'applied';
    }

    private function store(string $type, array $row, array $won, array $edit, bool $clearing): void
    {
        $new = ['rev' => self::nextRev($this->pdo)];
        foreach ($won as $field => $value) {
            $new += [$field => $value, "{$field}_at" => max($edit['at'], $row["{$field}_at"]), "{$field}_rev" => $new['rev'],
                "{$field}_op" => $edit['op'], "{$field}_dev" => $edit['dev']];
        }
        if ($type === 'item') {
            $new['changed_by'] = $edit['by'];
            if (isset($won['deleted'])) {
                $new['cleared'] = (int)($won['deleted'] && $clearing);
            }
        }
        $sets = implode(',', array_map(static fn(string $c): string => "{$c} = ?", array_keys($new)));
        Db::run($this->pdo, "UPDATE {$type}s SET {$sets} WHERE id = ?", [...array_values($new), $row['id']]);
    }

    private function canSee(array $me, string $listId): bool
    {
        return Db::row($this->pdo, 'SELECT 1 FROM lists l WHERE l.id = ? AND ' . self::VISIBLE, [$listId, $me['id']]) !== null;
    }

    private function changes(array $me, int $cursor, string $epoch, array $results): array
    {
        $c = Db::row($this->pdo, 'SELECT rev, purged_rev, epoch FROM counter');
        // Start the phone's copy over if it is new, the server was restored from a copy, or items it
        // never heard were removed are now gone for good.
        $reset = $cursor === 0 || $epoch !== $c['epoch'] || $cursor < $c['purged_rev'];
        $since = $reset ? 0 : $cursor;
        $lists = Db::all($this->pdo, 'SELECT l.*, ' . self::SHARED . ' shared FROM lists l WHERE l.rev > ? AND ' . self::VISIBLE . ' ORDER BY l.rev', [$since, $me['id']]);
        $items = Db::all($this->pdo, 'SELECT i.*, ' . self::REMOVED_AT . ' removed_at FROM items i JOIN lists l ON l.id = i.list_id WHERE i.rev > ? AND '
            . self::VISIBLE . ' ORDER BY i.rev', [$since, $me['id']]);
        // A phone drops the lists that are not in here: they are no longer shared with this person.
        $ids = array_column(Db::all($this->pdo, 'SELECT l.id FROM lists l WHERE ' . self::VISIBLE, [$me['id']]), 'id');
        return [
            'ok' => true, 'epoch' => $c['epoch'], 'cursor' => $c['rev'], 'reset' => $reset, 'results' => $results, 'list_ids' => $ids,
            'lists' => array_map(static fn(array $l): array => [
                'id' => $l['id'], 'name' => $l['name'], 'archived' => (bool)$l['archived'], 'shared' => $l['shared'], 'created_at' => $l['created_at'], 'rev' => $l['rev'],
            ], $lists),
            'items' => array_map(static fn(array $i): array => [
                'id' => $i['id'], 'list' => $i['list_id'], 'text' => $i['text'], 'done' => (bool)$i['done'],
                'done_at' => $i['done_at'], 'deleted' => (bool)$i['deleted'], 'deleted_at' => $i['deleted'] ? $i['removed_at'] : $i['deleted_at'],
                'created_at' => $i['created_at'], 'changed_by' => $i['changed_by'], 'rev' => $i['rev'],
            ], $items),
        ];
    }

    /** Nightly: drop items removed over 30 days ago, and the memory of very old changes. */
    public function purge(): array
    {
        return Db::write($this->pdo, function (): array {
            $old = $this->now() - self::KEEP_REMOVED_MS;
            $gone = Db::row($this->pdo, 'SELECT max(rev) top, count(*) n FROM items i WHERE deleted = 1 AND ' . self::REMOVED_AT . ' < ?', [$old]);
            if ($gone['n'] > 0) {
                Db::run($this->pdo, 'DELETE FROM items AS i WHERE deleted = 1 AND ' . self::REMOVED_AT . ' < ?', [$old]);
                Db::run($this->pdo, 'UPDATE counter SET purged_rev = max(purged_rev, ?)', [$gone['top']]);
            }
            $ops = Db::run($this->pdo, 'DELETE FROM applied_ops WHERE at < ?', [$this->now() - 6 * self::KEEP_REMOVED_MS]);
            // An expired invite of someone who has not joined stays: it says who may send them a new one.
            Db::run($this->pdo, 'DELETE FROM invites WHERE expires_at < ? AND person_id IN (SELECT id FROM people WHERE password_hash IS NOT NULL)', [$this->now() - self::KEEP_REMOVED_MS]);
            return ['items' => $gone['n'], 'changes' => $ops];
        });
    }
}
