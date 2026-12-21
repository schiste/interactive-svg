<?php
declare(strict_types=1);

// An error whose message is safe and useful to show to the author.
final class PublisherError extends RuntimeException
{
    public function __construct(string $message, public readonly int $status = 400)
    {
        parent::__construct($message);
    }
}

// The settings, read from a file that must live outside the web root (a git checkout that two
// web servers expose).
final class Config
{
    public const SITE = 'https://interactive-svg.toolforge.org';
    public const REDIRECT_URI = self::SITE . '/api/callback.php';
    public const OAUTH = 'https://meta.wikimedia.org/w/rest.php/oauth2';
    public const USER_AGENT = 'interactive-svg-publisher/1.0 (https://interactive-svg.toolforge.org/; tools.interactive-svg@toolforge.org)';
    public const ENV = 'INTERACTIVE_SVG_CONFIG';
    public const DEFAULT_PATH = '/data/project/interactive-svg/publisher-config.json';
    public const DEFAULT_API = 'https://commons.wikimedia.org/w/api.php';

    private function __construct(
        public readonly string $clientId,
        #[\SensitiveParameter] public readonly string $clientSecret,
        public readonly string $apiUrl,
        public readonly string $sessionDir,
    ) {
    }

    // Null means "signing in is not available". The reason goes to the server log, without values.
    public static function load(?string $path = null): ?self
    {
        $path ??= getenv(self::ENV) ?: self::DEFAULT_PATH;
        if (!is_file($path)) {
            return null;
        }
        $real = realpath($path);
        if ($real === false || self::insideWebRoot($real)) {
            return self::refuse('the config file is inside the web root');
        }
        if ((fileperms($real) & 0077) !== 0) {
            return self::refuse('the config file must have mode 0600');
        }
        $raw = is_readable($real) ? file_get_contents($real) : false;
        $data = $raw === false ? null : json_decode($raw, true);
        if (!is_array($data)) {
            return self::refuse('the config file is not readable JSON');
        }
        $id = $data['client_id'] ?? '';
        $secret = $data['client_secret'] ?? '';
        if (!is_string($id) || !is_string($secret) || $id === '' || $secret === ''
            || str_contains($id . $secret, 'REPLACE_WITH')) {
            return self::refuse('client_id or client_secret is missing');
        }
        $api = $data['api_url'] ?? self::DEFAULT_API;
        // Access tokens are sent to this address, so it can only be a Wikimedia wiki.
        if (!is_string($api)
            || !preg_match('~^https://([a-z0-9-]+\.)+(wikimedia|wikipedia)\.org/w/api\.php$~D', $api)) {
            return self::refuse('api_url is not a Wikimedia api.php address');
        }
        return new self($id, $secret, $api, dirname($real) . '/publisher-sessions');
    }

    public static function insideWebRoot(string $realPath): bool
    {
        return str_starts_with($realPath . '/', dirname(__DIR__, 2) . '/');
    }

    private static function refuse(string $why): null
    {
        error_log('interactive-svg publisher: not configured: ' . $why);
        return null;
    }
}
