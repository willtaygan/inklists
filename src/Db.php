<?php
declare(strict_types=1);
namespace InkLists;

use PDO;

final class Db
{
    /** version => file. Never edit a file that has shipped: add the next number. */
    public static function migrations(): array
    {
        $files = [];
        foreach (glob(dirname(__DIR__) . '/migrations/[0-9][0-9][0-9]_*.sql') as $file) {
            $files[(int)basename($file)] = $file;
        }
        ksort($files);
        return $files;
    }

    private static function connect(string $path, bool $create = false): PDO
    {
        $pdo = new PDO('sqlite:' . $path, null, null, [
            PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION,
            PDO::ATTR_DEFAULT_FETCH_MODE => PDO::FETCH_ASSOC,
            // Only migrate may start a new file: an empty one beside the -wal of lists that were just moved would erase it.
            PDO::SQLITE_ATTR_OPEN_FLAGS => PDO::SQLITE_OPEN_READWRITE | ($create ? PDO::SQLITE_OPEN_CREATE : 0),
        ]);
        $pdo->exec('PRAGMA busy_timeout = 5000');
        $pdo->exec('PRAGMA foreign_keys = ON');
        return $pdo;
    }

    public static function open(string $path): PDO
    {
        if (!is_file($path)) {
            throw new \RuntimeException('The database does not exist; run bin/admin.php migrate');
        }
        $pdo = self::connect($path);
        if ((int)$pdo->query('PRAGMA user_version')->fetchColumn() !== array_key_last(self::migrations())) {
            throw new \RuntimeException('The database version does not match this release');
        }
        return $pdo;
    }

    /** Create or upgrade. Refuses a database from a newer release, or one whose migrations were edited. */
    public static function migrate(string $path): array
    {
        $pdo = self::connect($path, true);
        $pdo->exec('PRAGMA journal_mode = WAL');
        $pdo->exec('CREATE TABLE IF NOT EXISTS schema_meta (version INTEGER PRIMARY KEY, checksum TEXT NOT NULL) STRICT');
        $known = self::migrations();
        $from = (int)$pdo->query('PRAGMA user_version')->fetchColumn();
        foreach (self::all($pdo, 'SELECT version, checksum FROM schema_meta') as $row) {
            $file = $known[$row['version']] ?? throw new \RuntimeException('The database is from a newer release');
            if (!hash_equals($row['checksum'], self::checksum($file))) {
                throw new \RuntimeException("Migration {$row['version']} was changed after it was applied");
            }
        }
        foreach ($known as $version => $file) {
            if ($version <= $from) {
                continue;
            }
            self::write($pdo, static function () use ($pdo, $version, $file): void {
                $pdo->exec((string)file_get_contents($file));
                self::run($pdo, 'INSERT INTO schema_meta VALUES (?, ?)', [$version, self::checksum($file)]);
                $pdo->exec("PRAGMA user_version = {$version}");
            });
        }
        return ['from' => $from, 'to' => array_key_last($known)];
    }

    private static function checksum(string $file): string
    {
        return hash('sha256', str_replace("\r\n", "\n", (string)file_get_contents($file)));
    }

    /** Run $work holding the write lock from the start, so nothing it reads can change under it. */
    public static function write(PDO $pdo, callable $work): mixed
    {
        $pdo->exec('BEGIN IMMEDIATE');
        try {
            $result = $work();
            $pdo->exec('COMMIT');
            return $result;
        } catch (\Throwable $e) {
            $pdo->exec('ROLLBACK');
            throw $e;
        }
    }

    /** Binds whole numbers as numbers: PDO's execute($args) sends text, and in SQLite '1' = 1 is false. */
    private static function query(PDO $pdo, string $sql, array $args): \PDOStatement
    {
        $stmt = $pdo->prepare($sql);
        foreach (array_values($args) as $i => $value) {
            $stmt->bindValue($i + 1, $value, match (true) {
                is_int($value) => PDO::PARAM_INT,
                $value === null => PDO::PARAM_NULL,
                default => PDO::PARAM_STR,
            });
        }
        $stmt->execute();
        return $stmt;
    }

    public static function all(PDO $pdo, string $sql, array $args = []): array
    {
        return self::query($pdo, $sql, $args)->fetchAll();
    }

    public static function row(PDO $pdo, string $sql, array $args = []): ?array
    {
        return self::all($pdo, $sql, $args)[0] ?? null;
    }

    public static function run(PDO $pdo, string $sql, array $args = []): int
    {
        return self::query($pdo, $sql, $args)->rowCount();
    }

    public static function nowMs(): int
    {
        return (int)floor(microtime(true) * 1000);
    }

    public static function id(string $prefix): string
    {
        return $prefix . '_' . bin2hex(random_bytes(12));
    }
}
