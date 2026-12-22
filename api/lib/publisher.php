<?php
declare(strict_types=1);

// What each endpoint does, free of PHP's request globals so test/api/run.php can drive it.
// $session is the author's server-side session:
//   login: {state, verifier, at}; user, csrf, tokens: {access, refresh, expires};
//   stash: {our id => {key, filename, hasCode}}
final class Publisher
{
    private const LOGIN_SECONDS = 600;
    private const MAX_STASHED = 10;
    private readonly OAuth $oauth;

    public function __construct(private readonly Config $config, private readonly HttpClient $http, private readonly int $now)
    {
        $this->oauth = new OAuth($config, $http);
    }

    public function beginLogin(array &$session): string
    {
        $session['login'] = ['state' => OAuth::randomToken(), 'verifier' => OAuth::randomToken(), 'at' => $this->now];
        return $this->oauth->authorizeUrl($session['login']['state'], $session['login']['verifier']);
    }

    // Returns the outcome for publish.html: ok, cancelled or failed. On "ok" the session holds
    // only the new sign-in; the caller must also give it a new id.
    public function finishLogin(array &$session, #[\SensitiveParameter] array $query): string
    {
        $login = $session['login'] ?? null;
        unset($session['login']); // one use, whatever happens
        $state = $query['state'] ?? null;
        if (!is_string($login['state'] ?? null) || !is_string($login['verifier'] ?? null) || !is_int($login['at'] ?? null) || !is_string($state) || !hash_equals($login['state'], $state)
            || $this->now - $login['at'] > self::LOGIN_SECONDS) {
            return 'failed';
        }
        if (isset($query['error'])) {
            return $query['error'] === 'access_denied' ? 'cancelled' : 'failed';
        }
        $code = $query['code'] ?? null;
        if (!is_string($code) || $code === '') {
            return 'failed';
        }
        try {
            $tokens = $this->oauth->exchangeCode($code, $login['verifier'], $this->now);
            $user = $this->oauth->userName($tokens['access']);
        } catch (PublisherError | TransportError) {
            return 'failed';
        }
        $session = ['user' => $user, 'csrf' => OAuth::randomToken(), 'tokens' => $tokens, 'stash' => []];
        return 'ok';
    }

    public static function checkCsrf(array $session, ?string $header): void
    {
        if (!is_string($session['user'] ?? null)) {
            throw new PublisherError('Sign in first.', 401);
        }
        if ($header === null || !hash_equals($session['csrf'], $header)) {
            throw new PublisherError('This page is out of date. Reload it and try again.', 403);
        }
    }

    /** @return array{ok: bool, stash: ?string, filename: string, warnings: array, error: ?string} */
    public function stash(array &$session, string $svg, string $fileName): array
    {
        $name = FilePage::fileName($fileName);
        $hasCode = SvgCheck::check($svg);
        $result = $this->commons($session)->stash($svg, $name);
        $id = null;
        if ($result['key'] !== null) {
            $id = OAuth::randomToken();
            $kept = array_slice($session['stash'] ?? [], -(self::MAX_STASHED - 1), null, true);
            $session['stash'] = $kept + [$id => ['key' => $result['key'], 'filename' => $name, 'hasCode' => $hasCode]];
        }
        return [
            'ok' => $id !== null,
            'stash' => $id,
            'filename' => $name,
            'warnings' => $result['warnings'],
            'error' => $id === null ? 'Commons raised a warning, so this file cannot be published as it is.' : null,
        ];
    }

    /** @return array{ok: true, page: string, error: null} */
    public function publish(array &$session, array $input): array
    {
        $id = $input['stash'] ?? null;
        $entry = is_string($id) ? ($session['stash'][$id] ?? null) : null;
        if ($entry === null) {
            throw new PublisherError('Check the file with Commons first.', 409);
        }
        foreach (['filename', 'description', 'date', 'license'] as $field) {
            if (!is_string($input[$field] ?? null)) {
                throw new PublisherError("The field \"$field\" is missing.", 422);
            }
        }
        if (($input['ownWork'] ?? null) !== true) {
            throw new PublisherError('Confirm that the drawing is your own work.', 422);
        }
        if (FilePage::fileName($input['filename']) !== $entry['filename']) {
            throw new PublisherError('The file name changed. Check the file with Commons again.', 409);
        }
        $categories = $input['categories'] ?? [];
        $wikitext = FilePage::wikitext(
            $session['user'],
            $input['description'],
            $input['date'],
            $input['license'],
            is_array($categories) ? $categories : [],
            $entry['hasCode'],
        );
        $page = $this->commons($session)->publish($entry['key'], $entry['filename'], $wikitext);
        unset($session['stash'][$id]);
        return ['ok' => true, 'page' => $page, 'error' => null];
    }

    private function commons(array &$session): Commons
    {
        return new Commons($this->config->apiUrl, $this->http, function (bool $refresh) use (&$session): string {
            return $this->accessToken($session, $refresh);
        });
    }

    private function accessToken(array &$session, bool $forceRefresh): string
    {
        $tokens = $session['tokens'];
        if (!$forceRefresh && $tokens['expires'] - 60 > $this->now) {
            return $tokens['access'];
        }
        try {
            if ($tokens['refresh'] === null) {
                throw new PublisherError('Your sign-in is no longer valid. Sign in again.', 401);
            }
            $session['tokens'] = $this->oauth->refresh($tokens['refresh'], $this->now);
        } catch (PublisherError $e) {
            if ($e->status === 401) {
                $session = []; // signed out: nothing in it can be used any more
            }
            throw $e;
        }
        return $session['tokens']['access'];
    }
}
