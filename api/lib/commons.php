<?php
declare(strict_types=1);

final class ApiError extends RuntimeException
{
    public function __construct(public readonly string $apiCode, string $text)
    {
        parent::__construct($text);
    }
}

// The MediaWiki API calls the publisher makes, in the author's name.
// https://www.mediawiki.org/wiki/API:Upload
final class Commons
{
    /** @param Closure(bool): string $accessToken gives a valid token; true forces a refresh */
    public function __construct(
        private readonly string $apiUrl,
        private readonly HttpClient $http,
        private readonly Closure $accessToken,
    ) {
    }

    // Runs Commons' own checks and keeps the file in the author's upload stash. Nothing is public.
    /** @return array{key: ?string, warnings: array<array{code: string, message: string}>} */
    public function stash(string $svg, string $fileName): array
    {
        try {
            $upload = $this->upload(['filename' => $fileName, 'stash' => '1'], $svg);
        } catch (TransportError) {
            throw new PublisherError('Commons did not answer. Nothing was published. Try again.', 502);
        }
        $warnings = self::describeWarnings($upload['warnings'] ?? []);
        $key = $upload['filekey'] ?? null;
        if ($warnings === [] && (($upload['result'] ?? '') !== 'Success' || !is_string($key) || $key === '')) {
            throw new PublisherError('Commons did not accept the file and gave no reason. Nothing was published.', 502);
        }
        return ['key' => $warnings === [] ? $key : null, 'warnings' => $warnings];
    }

    // Makes a stashed file public. Returns the address of its page.
    public function publish(string $key, string $fileName, string $wikitext): string
    {
        try {
            $upload = $this->upload([
                'filename' => $fileName,
                'filekey' => $key,
                'text' => $wikitext,
                'comment' => 'Own work, uploaded with ' . Config::SITE . '/',
            ]);
        } catch (TransportError) {
            throw new PublisherError('Commons did not confirm the upload, so the file may or may not be public.'
                . ' Look at your uploads on Commons before trying again.', 502);
        }
        $warnings = self::describeWarnings($upload['warnings'] ?? []);
        if ($warnings !== []) {
            throw new PublisherError('Commons did not publish the file. ' . implode(' ', array_column($warnings, 'message')), 409);
        }
        if (($upload['result'] ?? '') !== 'Success') {
            throw new PublisherError('Commons did not publish the file and gave no reason.', 502);
        }
        $page = $upload['imageinfo']['descriptionurl'] ?? null;
        return is_string($page) && str_starts_with($page, 'https://')
            ? $page
            : dirname($this->apiUrl, 2) . '/wiki/File:' . rawurlencode(str_replace(' ', '_', $fileName));
    }

    /** @throws TransportError when the upload request itself got no usable answer */
    private function upload(array $params, #[\SensitiveParameter] ?string $svg = null): array
    {
        try {
            $token = $this->csrfToken();
            $answer = $this->call(['action' => 'upload', 'token' => $token] + $params, $svg);
        } catch (ApiError $e) {
            if (str_starts_with($e->apiCode, 'internal_api_error')) {
                throw new TransportError('server error'); // the outcome is not known
            }
            throw new PublisherError('Commons refused: ' . $e->getMessage(), 422);
        }
        if (!is_array($answer['upload'] ?? null)) {
            throw new TransportError('no upload result');
        }
        return $answer['upload'];
    }

    // The first call of every action, so it is also where an expired sign-in shows, before
    // anything that changes the wiki has been sent.
    private function csrfToken(): string
    {
        $params = ['action' => 'query', 'meta' => 'tokens', 'type' => 'csrf'];
        try {
            try {
                $answer = $this->call($params);
            } catch (ApiError $e) {
                if (!str_starts_with($e->apiCode, 'mwoauth-') && $e->apiCode !== 'assertuserfailed') {
                    throw $e;
                }
                $answer = $this->call($params, null, true);
            }
        } catch (TransportError) {
            throw new PublisherError('Commons did not answer. Nothing was published. Try again.', 502);
        }
        $token = $answer['query']['tokens']['csrftoken'] ?? null;
        if (!is_string($token) || $token === '' || $token === '+\\') {
            throw new PublisherError('Commons did not recognise your sign-in. Sign in again.', 401);
        }
        return $token;
    }

    private function call(array $params, #[\SensitiveParameter] ?string $svg = null, bool $refresh = false): array
    {
        // "assert" makes sure nothing is ever sent as an anonymous action.
        $params += ['format' => 'json', 'formatversion' => '2', 'errorformat' => 'plaintext', 'errorlang' => 'en', 'assert' => 'user'];
        $headers = ['Authorization: Bearer ' . ($this->accessToken)($refresh), 'Accept: application/json'];
        if ($svg === null) {
            $headers[] = 'Content-Type: application/x-www-form-urlencoded';
            $body = http_build_query($params);
        } else {
            $boundary = 'isvg' . bin2hex(random_bytes(16));
            $headers[] = 'Content-Type: multipart/form-data; boundary=' . $boundary;
            $body = self::multipart($boundary, $params, $svg);
        }
        $response = $this->http->request('POST', $this->apiUrl, $headers, $body);
        $data = $response->json();
        $error = $data['errors'][0] ?? null;
        if (is_array($error)) {
            throw new ApiError((string) ($error['code'] ?? 'unknown'), self::plain($error['text'] ?? '') ?: 'no reason given.');
        }
        if ($response->status === 401) {
            throw new ApiError('mwoauth-http-401', 'your sign-in is not valid.');
        }
        if ($response->status !== 200 || $data === null) {
            throw new TransportError('unusable answer');
        }
        return $data;
    }

    private static function multipart(string $boundary, array $params, string $svg): string
    {
        $body = '';
        foreach ($params as $name => $value) {
            $body .= "--$boundary\r\nContent-Disposition: form-data; name=\"$name\"\r\n\r\n$value\r\n";
        }
        return $body . "--$boundary\r\nContent-Disposition: form-data; name=\"file\"; filename=\"drawing.svg\"\r\n"
            . "Content-Type: image/svg+xml\r\n\r\n$svg\r\n--$boundary--\r\n";
    }

    // Commons' warnings are never overridden (no "ignorewarnings"); the author sees each of them.
    /** @return array<array{code: string, message: string}> */
    private static function describeWarnings(mixed $warnings): array
    {
        $out = [];
        foreach (is_array($warnings) ? $warnings : [] as $code => $detail) {
            $names = implode(', ', array_filter(array_map(self::plain(...), is_array($detail) ? array_values($detail) : [$detail])));
            $message = match ((string) $code) {
                'exists', 'exists-normalized', 'page-exists' => 'A file or page with this name already exists. Choose another name.',
                'duplicate' => 'The same file is already on Commons: ' . $names . '.',
                'duplicate-archive' => 'The same file was on Commons and was deleted: ' . $names . '.',
                'was-deleted' => 'A file with this name was deleted before. Choose another name.',
                'nochange', 'duplicateversions' => 'This is identical to a version already on Commons.',
                'badfilename' => 'Commons would change the file name to: ' . $names . '. Use that name or another one.',
                'bad-prefix' => 'The file name looks generic. Choose a name that says what the drawing shows.',
                default => 'Commons raised the warning "' . self::plain((string) $code) . '"' . ($names === '' ? '.' : ': ' . $names . '.'),
            };
            $out[] = ['code' => self::plain((string) $code), 'message' => $message];
        }
        return $out;
    }

    private static function plain(mixed $text): string
    {
        if (!is_scalar($text)) {
            return '';
        }
        $text = html_entity_decode(strip_tags((string) $text), ENT_QUOTES | ENT_HTML5, 'UTF-8');
        return mb_substr(trim((string) preg_replace('/\s+/u', ' ', $text)), 0, 600);
    }
}
