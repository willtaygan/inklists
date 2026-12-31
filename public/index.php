<?php
declare(strict_types=1);
/** The only entry point: Caddy sends every request here. docs/API.md describes the routes. */
namespace InkLists;

require dirname(__DIR__) . '/src/bootstrap.php';

const APP_VERSION = 1; // sent as `app` in every sync reply; no client uses it (the offline copy is named by sw.js from a hash of the files)
const SCREENS = [
    '/' => ['app.html', 'text/html; charset=utf-8'],
    '/app.js' => ['app.js', 'text/javascript; charset=utf-8'],
    '/confirm' => ['confirm.html', 'text/html; charset=utf-8'],
    '/confirm.js' => ['confirm.js', 'text/javascript; charset=utf-8'],
    '/core.js' => ['core.js', 'text/javascript; charset=utf-8'],
    '/app.css' => ['app.css', 'text/css; charset=utf-8'],
    '/sw.js' => ['sw.js', 'text/javascript; charset=utf-8'],
    '/manifest.webmanifest' => ['manifest.webmanifest', 'application/manifest+json'],
    '/icon-180.png' => ['icon-180.png', 'image/png'],
    '/icon-512.png' => ['icon-512.png', 'image/png'],
];

$local = PHP_SAPI === 'cli-server'; // the test server on this computer: plain http, so no Secure cookie
$cookieName = $local ? 'inklists' : '__Host-inklists';

function reply(array $body, int $status = 200): never
{
    http_response_code($status);
    header('Content-Type: application/json; charset=utf-8');
    header('Cache-Control: no-store');
    echo json_encode($body, JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE | JSON_THROW_ON_ERROR);
    exit;
}

/** Answers now, and lets the script go on: what happens after this cannot be told from how long the answer took. */
function replyFirst(array $body): void
{
    ignore_user_abort(true);
    $json = json_encode($body, JSON_THROW_ON_ERROR);
    header('Content-Type: application/json; charset=utf-8');
    header('Cache-Control: no-store');
    header('Content-Length: ' . strlen($json));
    echo $json;
    function_exists('fastcgi_finish_request') ? fastcgi_finish_request() : flush();
}

function setDevice(string $name, string $token, bool $local): void
{
    setcookie($name, $token, ['expires' => $token === '' ? 1 : time() + 400 * 86400, 'path' => '/',
        'secure' => !$local, 'httponly' => true, 'samesite' => 'Strict']);
}

$path = parse_url((string)$_SERVER['REQUEST_URI'], PHP_URL_PATH) ?: '/';
$method = $_SERVER['REQUEST_METHOD'];
header_remove('X-Powered-By');

if (isset(SCREENS[$path]) && in_array($method, ['GET', 'HEAD'], true)) {
    [$file, $type] = SCREENS[$path];
    $body = (string)file_get_contents(__DIR__ . "/static/{$file}");
    if ($path === '/sw.js') {
        // A changed screen changes the worker's bytes, which is how a phone notices the update.
        $all = '';
        foreach (SCREENS as [$name]) {
            $all .= hash_file('sha256', __DIR__ . "/static/{$name}");
        }
        $body = str_replace('__BUILD__', substr(hash('sha256', $all), 0, 12), $body);
    }
    $etag = '"' . substr(hash('sha256', $body), 0, 20) . '"';
    header("Content-Type: {$type}");
    header('Cache-Control: no-cache');
    header("ETag: {$etag}");
    header("Content-Security-Policy: default-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'");
    if (str_replace('W/', '', $_SERVER['HTTP_IF_NONE_MATCH'] ?? '') === $etag) {
        http_response_code(304);
        exit;
    }
    echo $body;
    exit;
}

try {
    if (!str_starts_with($path, '/api/v1/')) {
        throw new HttpError(404, 'not_found', 'There is nothing at this address.');
    }
    if ($method !== 'POST') {
        throw new HttpError(405, 'post_only', 'Every call is a POST.');
    }
    // Together these stop another website from using a signed-in browser: its page cannot send JSON
    // here without a permission this server never gives.
    if (!str_starts_with(strtolower($_SERVER['CONTENT_TYPE'] ?? ''), 'application/json')) {
        throw new HttpError(415, 'json_only', 'Send JSON.');
    }
    $origin = $_SERVER['HTTP_ORIGIN'] ?? null;
    if ($origin !== null && $origin !== ($local ? 'http://' : 'https://') . ($_SERVER['HTTP_HOST'] ?? '')) {
        throw new HttpError(403, 'wrong_origin', 'This request came from another website.');
    }
    $raw = (string)file_get_contents('php://input', false, null, 0, 1_048_577);
    if (strlen($raw) > 1_048_576) {
        throw new HttpError(413, 'too_big', 'The request is too big.');
    }
    $in = json_decode($raw === '' ? '{}' : $raw, true, 16);
    if (!is_array($in)) {
        throw new HttpError(400, 'bad_json', 'The request is not valid JSON.');
    }
    $text = static fn(string $key): string => is_string($in[$key] ?? null) ? $in[$key]
        : throw new HttpError(422, 'missing', "{$key} is missing.");

    $pdo = Db::open((string)getenv('INKLISTS_DB'));
    $mail = static fn(): Mail => Mail::open((string)getenv('INKLISTS_DB'))
        ?? throw new HttpError(503, 'no_email', 'This InkLists cannot send email. Ask the person who runs it for a link to choose a new password.');
    $auth = new Auth($pdo);
    $kind = ($in['kind'] ?? 'web') === 'app' ? 'app' : 'web';
    // A browser gets its token only as a cookie that scripts cannot read; an app gets it in the reply.
    $signedIn = static function (array $r) use ($kind, $cookieName, $local): never {
        if ($kind === 'web') {
            setDevice($cookieName, $r['token'], $local);
            unset($r['token']);
        }
        reply(['ok' => true] + $r);
    };

    switch ($path) {
        case '/api/v1/invite/check':
            reply(['ok' => true, 'can_send' => Mail::open((string)getenv('INKLISTS_DB')) !== null] + $auth->checkInvite($text('invite')));
        case '/api/v1/invite/accept':
            $signedIn($auth->acceptInvite($text('invite'), $text('password'), $kind, $text('device')));
        case '/api/v1/login':
            $signedIn($auth->login($text('name'), $text('password'), $kind, $text('device'), $_SERVER['REMOTE_ADDR'] ?? ''));
        case '/api/v1/email/confirm':
            reply(['ok' => true] + $auth->confirmEmail($text('token')));
        case '/api/v1/password/forgot':
            [$name, $post] = [$text('name'), $mail()];
            $auth->forgot($_SERVER['REMOTE_ADDR'] ?? '');
            replyFirst(['ok' => true]);
            try {
                $auth->sendReset($name, $post);
            } catch (\Throwable $e) {
                error_log('inklists mail: ' . $e->getMessage());
            }
            exit;
    }

    $bearer = preg_match('/^Bearer ([0-9a-f]{64})$/D', $_SERVER['HTTP_AUTHORIZATION'] ?? '', $m) ? $m[1] : null;
    $token = $bearer ?? (is_string($_COOKIE[$cookieName] ?? null) ? $_COOKIE[$cookieName] : '');
    $me = $auth->authenticate($token);
    if ($bearer === null && $me['refresh']) {
        setDevice($cookieName, $token, $local);
    }

    switch ($path) {
        case '/api/v1/sync':
            reply((new Sync($pdo))->sync($me, $in) + ['me' => ['id' => $me['id'], 'name' => $me['name'], 'is_admin' => $me['is_admin'], 'can_invite' => $me['can_invite']],
                'app' => APP_VERSION]);
        case '/api/v1/logout':
            $auth->revoke($me, $me['device_id']);
            setDevice($cookieName, '', $local);
            reply(['ok' => true]);
        case '/api/v1/devices':
            reply(['ok' => true, 'devices' => $auth->devices($me)]);
        case '/api/v1/devices/sign-out':
            $auth->revoke($me, $text('id'));
            reply(['ok' => true]);
        case '/api/v1/email':
            reply(['ok' => true, 'can_send' => Mail::open((string)getenv('INKLISTS_DB')) !== null] + $auth->email($me));
        case '/api/v1/email/change':
            $auth->changeEmail($me, $text('email'), $text('password'), $mail());
            reply(['ok' => true]);
        case '/api/v1/email/remove':
            $auth->removeEmail($me);
            reply(['ok' => true]);
        case '/api/v1/lists/sharing':
            reply(['ok' => true] + (new Sharing($pdo))->show($me, $text('id')));
        case '/api/v1/lists/share':
            (new Sharing($pdo))->change($me, $text('id'), $in['with'] ?? null, $in['others_add'] ?? null);
            reply(['ok' => true]);
        case '/api/v1/lists/add-people':
            (new Sharing($pdo))->add($me, $text('id'), $in['people'] ?? null);
            reply(['ok' => true]);
        case '/api/v1/people':
            reply(['ok' => true, 'people' => $auth->people($me), 'mail_failed' => Mail::failed((string)getenv('INKLISTS_DB'))]);
        case '/api/v1/people/add':
            reply(['ok' => true, 'person' => $auth->inviteNew($me, $text('name'))]);
        case '/api/v1/people/can-invite':
            $auth->setCanInvite($me, $text('id'), $in['on'] ?? null);
            reply(['ok' => true]);
        case '/api/v1/people/invite':
            Auth::requireAdmin($me);
            reply(['ok' => true, 'invite' => $auth->invite($text('id'), $me)]);
        case '/api/v1/people/remove':
            $auth->removePerson($me, $text('id'));
            reply(['ok' => true]);
    }
    throw new HttpError(404, 'not_found', 'There is nothing at this address.');
} catch (HttpError $e) {
    reply(['ok' => false, 'error' => $e->error, 'message' => $e->getMessage()], $e->status);
} catch (\Throwable $e) {
    error_log('inklists: ' . $e->getMessage() . ' at ' . basename($e->getFile()) . ':' . $e->getLine());
    reply(['ok' => false, 'error' => 'unavailable', 'message' => 'InkLists is not available right now. Your changes are safe on this phone.'], 503);
}
