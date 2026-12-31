<?php
declare(strict_types=1);
namespace InkLists;

/**
 * Sends one plain email at a time through a mailbox somewhere else, over an encrypted connection. Its settings are in mail.json
 * beside the database, written by `inklists-admin mail-setup`. Without that file InkLists sends no email.
 * What goes wrong is told by step and number only: a mail server's own words can hold the address.
 */
final class Mail
{
    private const NO_SUCH_ADDRESS = 1; // refused because of who it is for: the mailbox itself works
    public const MAYBE_SENT = 2; // the whole message was handed over, and then no answer came
    private const SECONDS = 12; // for all of it: a phone waits 15 for an answer

    private function __construct(private readonly array $to, private readonly string $failed) {}

    private static function file(string $database): string
    {
        return dirname($database) . '/mail.json';
    }

    /** When the mailbox last let us down, and at what step, until an email goes out again. */
    private static function failedFile(string $database): string
    {
        return dirname($database) . '/mail-failed.json';
    }

    /** For admins: nobody else would hear that people wait for emails that never come. @return ?array{at: int, why: string} */
    public static function failed(string $database): ?array
    {
        return json_decode((string)@file_get_contents(self::failedFile($database)), true);
    }

    public static function open(string $database): ?self
    {
        $file = self::file($database);
        return is_file($file) ? new self(json_decode((string)file_get_contents($file), true, 4, JSON_THROW_ON_ERROR), self::failedFile($database)) : null;
    }

    /** Signs in to the mailbox first, and saves the settings only if that works. Sends nothing. */
    public static function setUp(string $database, string $host, string $address, string $password, string $site): void
    {
        if (!preg_match('/^[a-z0-9.-]+(:\d+)?$/Di', $host) || !self::isAddress($address) || $password === '') {
            throw new \RuntimeException('Give the mail server, such as smtp.example.com, the mailbox address and its password');
        }
        $settings = ['host' => $host, 'address' => $address, 'password' => $password, 'site' => $site];
        (new self($settings, self::failedFile($database)))->talk(null);
        $file = self::file($database);
        $old = umask(0077);
        file_put_contents("{$file}.part", json_encode($settings, JSON_THROW_ON_ERROR));
        umask($old);
        rename("{$file}.part", $file);
        @unlink(self::failedFile($database));
    }

    public static function turnOff(string $database): void
    {
        foreach ([self::file($database), self::failedFile($database)] as $file) {
            if (is_file($file)) {
                unlink($file);
            }
        }
    }

    public static function isAddress(string $address): bool
    {
        return strlen($address) <= 254 && !preg_match('/[\s"<>]/', $address) && filter_var($address, FILTER_VALIDATE_EMAIL) !== false;
    }

    /** @param string $page '/#invite=' to choose a password, '/confirm#' for an address */
    public function link(string $token, string $page = '/#invite='): string
    {
        return "{$this->to['site']}{$page}{$token}"; // after a #, which browsers never send: it is in no log and no referrer
    }

    public function send(string $address, string $subject, string $text): void
    {
        $from = $this->to['address'];
        $letter = [$address, implode("\r\n", [
            "From: InkLists <{$from}>", "To: <{$address}>", "Subject: {$subject}", 'Date: ' . gmdate('D, d M Y H:i:s') . ' +0000',
            'Message-ID: <' . bin2hex(random_bytes(16)) . strrchr($from, '@') . '>', 'Auto-Submitted: auto-generated',
            'MIME-Version: 1.0', 'Content-Type: text/plain; charset=utf-8', 'Content-Transfer-Encoding: base64', '',
            chunk_split(base64_encode(str_replace("\n", "\r\n", $text)))])];
        try {
            $this->talk($letter);
        } catch (\RuntimeException $e) {
            if ($e->getCode() !== self::NO_SUCH_ADDRESS) {
                file_put_contents($this->failed, json_encode(['at' => Db::nowMs(), 'why' => $e->getMessage()], JSON_THROW_ON_ERROR), LOCK_EX);
            }
            throw $e;
        }
        @unlink($this->failed);
    }

    /** @param ?array{string, string} $letter who it is for and the whole message; null only signs in */
    private function talk(?array $letter): void
    {
        [$host, $port] = explode(':', $this->to['host']) + [1 => '465'];
        $here = $host === '127.0.0.1'; // the tests' mail server on this same computer
        $end = microtime(true) + self::SECONDS;
        $line = @stream_socket_client(($here ? 'tcp' : 'ssl') . "://{$host}:{$port}", $no, $why, 5);
        if (!$line) {
            throw new \RuntimeException("The mail server could not be reached over a safe connection ({$no}). It has to be one that is encrypted from the start, usually port 465, not 587");
        }
        $say = static function (string $step, ?string $words, int $want) use ($line, $end): void {
            if ($words !== null) {
                for ($rest = $words . "\r\n"; $rest !== ''; $rest = substr($rest, $n)) {
                    if (!($n = (int)@fwrite($line, $rest))) {
                        throw new \RuntimeException("The mail server stopped answering at {$step}");
                    }
                }
            }
            do {
                stream_set_timeout($line, max(1, (int)ceil($end - microtime(true))));
                $reply = microtime(true) < $end ? (string)@fgets($line, 2048) : '';
            } while (($reply[3] ?? '') === '-');
            if ((int)$reply !== $want) {
                throw new \RuntimeException("The mail server said no at {$step} (" . (int)$reply . ')', match (true) {
                    $step === 'receiver' && $reply !== '' && $reply[0] === '5' => self::NO_SUCH_ADDRESS,
                    $step === 'end of message' && $reply === '' => self::MAYBE_SENT,
                    default => 0,
                });
            }
        };
        try {
            $say('hello', null, 220);
            $say('hello', 'EHLO ' . (parse_url($this->to['site'], PHP_URL_HOST) ?: 'localhost'), 250);
            $say('sign-in', 'AUTH PLAIN ' . base64_encode("\0{$this->to['address']}\0{$this->to['password']}"), 235);
            if ($letter !== null) {
                $say('sender', "MAIL FROM:<{$this->to['address']}>", 250);
                $say('receiver', "RCPT TO:<{$letter[0]}>", 250);
                $say('message', 'DATA', 354);
                $say('end of message', $letter[1] . "\r\n.", 250);
            }
            @fwrite($line, "QUIT\r\n");
        } finally {
            fclose($line);
        }
    }
}
