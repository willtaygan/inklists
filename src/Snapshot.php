<?php
declare(strict_types=1);
namespace InkLists;

/**
 * Closed, checked copies of the live database, made with SQLite's own online copy (never a file copy,
 * which can miss changes still in the -wal file).
 */
final class Snapshot
{
    public const KEEP = 14;

    /** @param bool $strip leave out passwords, email addresses, invites and signed-in devices
     *  @param bool $signOut leave out invites and signed-in devices */
    public static function take(string $source, string $destination, bool $strip, bool $signOut = false): array
    {
        $part = $destination . '.part';
        foreach ([$part, "{$part}-journal"] as $old) {
            if (is_file($old)) {
                unlink($old);
            }
        }
        touch($part); // the login that collects the stripped copy must not be able to read it before it is stripped
        chmod($part, 0600);
        $from = new \SQLite3($source, SQLITE3_OPEN_READWRITE);
        $to = new \SQLite3($part);
        $from->enableExceptions(true);
        $to->enableExceptions(true);
        $from->busyTimeout(5000);
        $from->backup($to);
        $from->close();
        $to->exec('PRAGMA journal_mode = DELETE');
        if ($strip) {
            $to->exec('PRAGMA secure_delete = ON; BEGIN; DELETE FROM invites; DELETE FROM devices; DELETE FROM login_attempts;
                DELETE FROM email_checks;
                UPDATE people SET password_hash = NULL, email = NULL; COMMIT; VACUUM');
        }
        if ($signOut) {
            $to->exec('BEGIN; DELETE FROM invites; DELETE FROM devices; COMMIT');
            if ($to->querySingle("SELECT count(*) FROM sqlite_master WHERE name = 'email_checks'")) { // a copy from before 0.11 has none
                $to->exec('DELETE FROM email_checks');
            }
        }
        $ok = $to->querySingle('PRAGMA integrity_check') === 'ok' && $to->querySingle('SELECT count(*) FROM pragma_foreign_key_check') === 0;
        $counts = [];
        foreach (['people', 'lists', 'items'] as $table) {
            $counts[$table] = $to->querySingle("SELECT count(*) FROM {$table}");
        }
        $to->close();
        if (!$ok) {
            unlink($part);
            throw new \RuntimeException('The copy failed its integrity check; the previous copy was kept');
        }
        if ($strip) {
            chmod($part, 0640);
        }
        rename($part, $destination);
        return ['file' => basename($destination), 'sha256' => hash_file('sha256', $destination),
            'created_at' => gmdate('Y-m-d\TH:i:s\Z'), 'counts' => $counts];
    }

    /** Full copies stay private on the server; the stripped one is for the laptop to collect. */
    public static function nightly(string $database, string $privateDir, string $offsiteDir): array
    {
        $full = self::take($database, $privateDir . '/inklists-' . gmdate('Y-m-d') . '.sqlite', false);
        $copies = glob($privateDir . '/inklists-????-??-??.sqlite');
        sort($copies);
        foreach (array_slice($copies, 0, -self::KEEP) as $old) {
            unlink($old);
        }
        $offsite = self::take($database, $offsiteDir . '/inklists-offsite.sqlite', true);
        $manifest = $offsiteDir . '/inklists-offsite.json';
        file_put_contents("{$manifest}.part", json_encode($offsite, JSON_PRETTY_PRINT | JSON_THROW_ON_ERROR) . "\n");
        rename("{$manifest}.part", $manifest);
        return ['full' => $full, 'offsite' => $offsite, 'kept' => min(count($copies), self::KEEP)];
    }

    /** Makes a new database from a copy. A new epoch makes every phone start its copy over. Everyone has to sign in
     *  again: the copy may be from before a lost phone was signed out. */
    public static function restore(string $copy, string $database): array
    {
        if (!is_file($copy)) {
            throw new \RuntimeException('There is no copy at that path');
        }
        foreach (['', '-wal', '-shm'] as $suffix) {
            if (file_exists($database . $suffix)) {
                throw new \RuntimeException("{$database}{$suffix} already exists; move it aside first");
            }
        }
        // Made beside its place, so that a copy that cannot be used leaves nothing in the way of a good one.
        $new = $database . '.new';
        $clear = static fn() => array_map('unlink', array_filter(["{$new}", "{$new}-wal", "{$new}-shm", "{$new}.part", "{$new}.part-journal"], 'is_file'));
        $clear();
        try {
            $result = self::take($copy, $new, false, true);
            Db::migrate($new);
            Db::run(Db::open($new), 'UPDATE counter SET epoch = ?', [bin2hex(random_bytes(8))]);
        } catch (\Throwable $e) {
            $clear();
            throw new \RuntimeException("This copy cannot be used ({$e->getMessage()}). Nothing was put in place; try another copy");
        }
        rename($new, $database);
        return $result['counts'];
    }
}
