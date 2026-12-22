<?php
declare(strict_types=1);

// OAuth 2 authorization code flow with PKCE against Meta-Wiki.
// https://www.mediawiki.org/wiki/OAuth/For_Developers
final class OAuth
{
    public function __construct(private readonly Config $config, private readonly HttpClient $http)
    {
    }

    public static function randomToken(): string
    {
        return self::base64url(random_bytes(32));
    }

    public function authorizeUrl(string $state, #[\SensitiveParameter] string $verifier): string
    {
        return Config::OAUTH . '/authorize?' . http_build_query([
            'response_type' => 'code',
            'client_id' => $this->config->clientId,
            'redirect_uri' => Config::REDIRECT_URI,
            'state' => $state,
            'code_challenge' => self::base64url(hash('sha256', $verifier, true)),
            'code_challenge_method' => 'S256',
        ], '', '&', PHP_QUERY_RFC3986);
    }

    /** @return array{access: string, refresh: ?string, expires: int} */
    public function exchangeCode(#[\SensitiveParameter] string $code, #[\SensitiveParameter] string $verifier, int $now): array
    {
        return $this->tokenRequest([
            'grant_type' => 'authorization_code',
            'code' => $code,
            'redirect_uri' => Config::REDIRECT_URI,
            'code_verifier' => $verifier,
        ], $now);
    }

    /** @return array{access: string, refresh: ?string, expires: int} */
    public function refresh(#[\SensitiveParameter] string $refreshToken, int $now): array
    {
        $tokens = $this->tokenRequest(['grant_type' => 'refresh_token', 'refresh_token' => $refreshToken], $now);
        $tokens['refresh'] ??= $refreshToken;
        return $tokens;
    }

    public function userName(#[\SensitiveParameter] string $accessToken): string
    {
        $response = $this->http->request('GET', Config::OAUTH . '/resource/profile', [
            'Authorization: Bearer ' . $accessToken,
            'Accept: application/json',
        ]);
        $name = $response->json()['username'] ?? null;
        if ($response->status !== 200 || !is_string($name) || $name === '' || preg_match('/[\[\]{}|#<>\/\x00-\x1f]/', $name)) {
            throw new PublisherError('Wikimedia did not confirm who you are. Try signing in again.', 502);
        }
        return $name;
    }

    private function tokenRequest(#[\SensitiveParameter] array $fields, int $now): array
    {
        $response = $this->http->request('POST', Config::OAUTH . '/access_token', [
            'Content-Type: application/x-www-form-urlencoded',
            'Accept: application/json',
        ], http_build_query($fields + [
            'client_id' => $this->config->clientId,
            'client_secret' => $this->config->clientSecret,
        ]));
        $data = $response->json();
        if ($response->status !== 200 || !is_string($data['access_token'] ?? null) || $data['access_token'] === '') {
            // 4xx: Wikimedia refused the code or refresh token. Anything else may pass.
            $refused = $response->status >= 400 && $response->status < 500 && $response->status !== 429;
            error_log('interactive-svg publisher: token request failed, HTTP ' . $response->status);
            throw new PublisherError($refused
                ? 'Your sign-in is no longer valid. Sign in again.'
                : 'Wikimedia could not complete the sign-in. Try again in a moment.', $refused ? 401 : 502);
        }
        $refresh = $data['refresh_token'] ?? null;
        return [
            'access' => $data['access_token'],
            'refresh' => is_string($refresh) && $refresh !== '' ? $refresh : null,
            'expires' => $now + max(0, (int) ($data['expires_in'] ?? 3600)),
        ];
    }

    private static function base64url(string $bytes): string
    {
        return rtrim(strtr(base64_encode($bytes), '+/', '-_'), '=');
    }
}
