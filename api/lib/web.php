<?php
declare(strict_types=1);

// Shared by the endpoints: safe error handling, response headers, the session cookie.
require_once __DIR__ . '/config.php';
require_once __DIR__ . '/http.php';
require_once __DIR__ . '/oauth.php';
require_once __DIR__ . '/svgcheck.php';
require_once __DIR__ . '/filepage.php';
require_once __DIR__ . '/commons.php';
require_once __DIR__ . '/publisher.php';

final class Web
{
    // __Host-: Secure, no Domain, so no other site on toolforge.org can read or set it.
    private const COOKIE = '__Host-isvg-publisher';
    private const LOGIN_COOKIE = '__Host-isvg-login';
    private const LOGIN_SECONDS = 600;
    private const IDLE_SECONDS = 4 * 3600;

    public static function start(string $method): void
    {
        ini_set('display_errors', '0');
        ini_set('zend.exception_ignore_args', '1');
        header('Cache-Control: no-store');
        header('X-Content-Type-Options: nosniff');
        header('Referrer-Policy: no-referrer');
        header("Content-Security-Policy: default-src 'none'; frame-ancestors 'none'");
        set_exception_handler(static function (Throwable $e): void {
            if ($e instanceof PublisherError) {
                self::json(['ok' => false, 'error' => $e->getMessage()], $e->status);
            }
            // Class and place only: a message could quote a request.
            error_log(sprintf('interactive-svg publisher: %s at %s:%d', get_class($e), basename($e->getFile()), $e->getLine()));
            self::json(['ok' => false, 'error' => 'Something went wrong on this site. Try again later.'], 500);
        });
        if (($_SERVER['REQUEST_METHOD'] ?? '') !== $method) {
            header('Allow: ' . $method);
            throw new PublisherError('Method not allowed.', 405);
        }
    }

    // Starts the session; without $create, only when the browser already has one.
    public static function session(Config $config, bool $create): bool
    {
        $dir = $config->sessionDir;
        $id = $_COOKIE[self::COOKIE] ?? null;
        // An unknown id must not make a new file: only a completed sign-in does that.
        if (!$create && (!is_string($id) || !preg_match('/^[A-Za-z0-9,-]{22,256}$/D', $id) || !is_file("$dir/sess_$id"))) {
            return false;
        }
        if (!is_dir($dir)) {
            @mkdir($dir, 0700);
        }
        clearstatcache();
        if (!is_dir($dir) || (fileperms($dir) & 0077) !== 0 || Config::insideWebRoot((string) realpath($dir))) {
            throw new RuntimeException('unsafe session directory');
        }
        session_name(self::COOKIE);
        session_set_cookie_params(['lifetime' => 0, 'path' => '/', 'secure' => true, 'httponly' => true, 'samesite' => 'Lax']);
        $started = session_start([
            'save_handler' => 'files',
            'save_path' => $dir,
            'use_strict_mode' => 1,
            'use_only_cookies' => 1,
            'cache_limiter' => '',
            'gc_maxlifetime' => self::IDLE_SECONDS,
            'gc_probability' => 1,
            'gc_divisor' => 50,
        ]);
        if (!$started) {
            throw new RuntimeException('session did not start');
        }
        if (time() - ($_SESSION['seen'] ?? time()) > self::IDLE_SECONDS) {
            $_SESSION = [];
        }
        $_SESSION['seen'] = time();
        return true;
    }

    // A sign-in under way lives in the browser, so starting one stores nothing on the server.
    public static function keepLogin(?array $login): void
    {
        setcookie(self::LOGIN_COOKIE, $login === null ? '' : json_encode($login), [
            'expires' => $login === null ? 1 : time() + self::LOGIN_SECONDS,
            'path' => '/', 'secure' => true, 'httponly' => true, 'samesite' => 'Lax',
        ]);
    }

    public static function takeLogin(): array
    {
        self::keepLogin(null); // one use
        $raw = $_COOKIE[self::LOGIN_COOKIE] ?? null;
        $login = is_string($raw) ? json_decode($raw, true) : null;
        return is_array($login) ? ['login' => $login] : [];
    }

    // For every POST: the author's session, our own page as the origin, and the CSRF header.
    public static function signedIn(): Config
    {
        $config = Config::load() ?? throw new PublisherError('Signing in is not available yet.', 503);
        $origin = $_SERVER['HTTP_ORIGIN'] ?? null;
        if ($origin !== null && $origin !== Config::SITE) {
            throw new PublisherError('Requests must come from this site.', 403);
        }
        if (!self::session($config, false)) {
            throw new PublisherError('Sign in first.', 401);
        }
        Publisher::checkCsrf($_SESSION, $_SERVER['HTTP_X_CSRF'] ?? null);
        return $config;
    }

    public static function publisher(Config $config): Publisher
    {
        return new Publisher($config, new CurlHttpClient(), time());
    }

    public static function endSession(): void
    {
        $_SESSION = [];
        session_destroy();
        setcookie(self::COOKIE, '', ['expires' => 1, 'path' => '/', 'secure' => true, 'httponly' => true, 'samesite' => 'Lax']);
    }

    public static function json(array $data, int $status = 200): never
    {
        http_response_code($status);
        header('Content-Type: application/json; charset=utf-8');
        echo json_encode($data, JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE | JSON_INVALID_UTF8_SUBSTITUTE);
        exit;
    }

    public static function redirect(string $url): never
    {
        header('Location: ' . $url, true, 303);
        exit;
    }

    public static function backToPage(string $outcome): never
    {
        self::redirect(Config::SITE . '/publish.html?signin=' . $outcome);
    }
}
