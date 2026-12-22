<?php
declare(strict_types=1);

final class HttpResponse
{
    public function __construct(public readonly int $status, public readonly string $body)
    {
    }

    public function json(): ?array
    {
        $data = json_decode($this->body, true);
        return is_array($data) ? $data : null;
    }
}

// No answer arrived. The request may still have taken effect.
final class TransportError extends RuntimeException
{
}

// Injected everywhere, so test/api/run.php can replace the network.
interface HttpClient
{
    /** @param string[] $headers */
    public function request(string $method, string $url, array $headers = [], ?string $body = null): HttpResponse;
}

final class CurlHttpClient implements HttpClient
{
    public function request(string $method, string $url, #[\SensitiveParameter] array $headers = [], #[\SensitiveParameter] ?string $body = null): HttpResponse
    {
        $ch = curl_init($url);
        curl_setopt_array($ch, [
            CURLOPT_CUSTOMREQUEST => $method,
            CURLOPT_RETURNTRANSFER => true,
            CURLOPT_FOLLOWLOCATION => false,
            CURLOPT_PROTOCOLS => CURLPROTO_HTTPS,
            CURLOPT_CONNECTTIMEOUT => 10,
            CURLOPT_TIMEOUT => 60,
            CURLOPT_USERAGENT => Config::USER_AGENT,
            CURLOPT_HTTPHEADER => [...$headers, 'Expect:'],
        ]);
        if ($body !== null) {
            curl_setopt($ch, CURLOPT_POSTFIELDS, $body);
        }
        $answer = curl_exec($ch);
        $status = (int) curl_getinfo($ch, CURLINFO_RESPONSE_CODE);
        curl_close($ch);
        if (!is_string($answer)) {
            throw new TransportError('no response');
        }
        return new HttpResponse($status, $answer);
    }
}
