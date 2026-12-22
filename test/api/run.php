<?php
declare(strict_types=1);

// Tests for api/lib with a fake network. Needs no wiki, credentials or web server:
//   php test/api/run.php
if (PHP_SAPI !== 'cli') { // the checkout is a web root
    http_response_code(404);
    exit;
}
error_reporting(E_ALL);
ini_set('error_log', '/dev/null');
set_error_handler(static function (int $no, string $message, string $file, int $line): bool {
    if ((error_reporting() & $no) === 0) {
        return false;
    }
    throw new ErrorException($message, 0, $no, $file, $line);
});
foreach (['curl', 'dom', 'libxml', 'mbstring', 'json', 'session'] as $extension) {
    if (!extension_loaded($extension)) {
        fwrite(STDERR, "The PHP extension $extension is missing: the backend cannot work here.\n");
        exit(1);
    }
}

require __DIR__ . '/../../api/lib/web.php';

final class FakeHttp implements HttpClient
{
    public array $requests = [];
    /** @var array<HttpResponse|TransportError> */
    private array $answers = [];

    public function will(int|TransportError $status, array|string $body = ''): self
    {
        $this->answers[] = $status instanceof TransportError ? $status
            : new HttpResponse($status, is_array($body) ? json_encode($body) : $body);
        return $this;
    }

    public function request(string $method, string $url, array $headers = [], ?string $body = null): HttpResponse
    {
        $this->requests[] = ['method' => $method, 'url' => $url, 'headers' => $headers, 'body' => $body];
        $answer = array_shift($this->answers) ?? throw new LogicException("unexpected request to $url");
        return $answer instanceof TransportError ? throw $answer : $answer;
    }

    public function left(): int
    {
        return count($this->answers);
    }
}

$passed = 0;
$failed = 0;
function test(string $name, callable $body): void
{
    global $passed, $failed;
    try {
        $body();
        $passed++;
    } catch (Throwable $e) {
        $failed++;
        echo "FAIL $name\n     ", get_class($e), ': ', $e->getMessage(), ' (', basename($e->getFile()), ':', $e->getLine(), ")\n";
    }
}
function same(mixed $expected, mixed $actual, string $what = 'value'): void
{
    if ($expected !== $actual) {
        throw new Exception("$what: expected " . var_export($expected, true) . ', got ' . var_export($actual, true));
    }
}
function contains(string $needle, string $haystack): void
{
    if (!str_contains($haystack, $needle)) {
        throw new Exception("missing \"$needle\" in: $haystack");
    }
}
function lacks(string $needle, string $haystack): void
{
    if (str_contains($haystack, $needle)) {
        throw new Exception("unexpected \"$needle\" in: $haystack");
    }
}
function refuses(int $status, callable $body): string
{
    try {
        $body();
    } catch (PublisherError $e) {
        same($status, $e->status, 'status of "' . $e->getMessage() . '"');
        return $e->getMessage();
    }
    throw new Exception('nothing was refused');
}
function removeTree(string $dir): void
{
    foreach (array_diff(scandir($dir), ['.', '..']) as $entry) {
        is_dir("$dir/$entry") ? removeTree("$dir/$entry") : unlink("$dir/$entry");
    }
    rmdir($dir);
}

$tmp = sys_get_temp_dir() . '/isvg-test-' . bin2hex(random_bytes(6));
mkdir($tmp, 0700);
register_shutdown_function(static fn () => removeTree($tmp));
function writeConfig(string $path, array $data, int $mode = 0600): string
{
    file_put_contents($path, json_encode($data));
    chmod($path, $mode);
    return $path;
}
$good = ['client_id' => 'fake-id', 'client_secret' => 'fake-secret'];
$config = Config::load(writeConfig("$tmp/config.json", $good));
$now = 1_800_000_000;

function svg(string $inside = '', string $before = ''): string
{
    return $before . '<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 9 9">' . $inside . '</svg>';
}
function block(string $code, ?string $hash = null, string $version = '1', string $autoplay = 'tour'): string
{
    return '<metadata id="isvg-behaviour" data-isvg-version="' . $version . '" data-isvg-autoplay="' . $autoplay
        . '" data-isvg-sha256="' . ($hash ?? hash('sha256', $code)) . '"><![CDATA[' . $code . ']]></metadata>';
}
function signedIn(int $now, array $more = []): array
{
    return $more + ['user' => 'Ada', 'csrf' => 'c', 'stash' => [], 'tokens' => ['access' => 'AT', 'refresh' => 'RT', 'expires' => $now + 3600]];
}
function form(array $more = []): array
{
    return $more + ['stash' => 'S', 'filename' => 'My drawing.svg', 'description' => 'A drawing', 'date' => '2026-12-01',
        'license' => 'cc-by-sa-4.0', 'categories' => ['Clocks'], 'ownWork' => true];
}
const TOKEN = ['query' => ['tokens' => ['csrftoken' => 'WIKI+\\']]];
$stashed = ['stash' => ['S' => ['key' => 'KEY.svg', 'filename' => 'My drawing.svg', 'hasCode' => true]]];

// ---- Config ----
test('config loads, with Commons as the default wiki', function () use ($config, $tmp) {
    same('https://commons.wikimedia.org/w/api.php', $config->apiUrl);
    same(realpath($tmp) . '/publisher-sessions', $config->sessionDir);
});
test('config is refused when missing, public, unfinished or pointing elsewhere', function () use ($tmp, $good) {
    same(null, Config::load("$tmp/none.json"));
    same(null, Config::load(writeConfig("$tmp/a.json", $good, 0644)), 'mode 0644');
    same(null, Config::load(writeConfig("$tmp/b.json", ['client_secret' => ''] + $good)), 'empty secret');
    same(null, Config::load(writeConfig("$tmp/c.json", ['api_url' => 'https://evil.example/w/api.php'] + $good)), 'other host');
    same(null, Config::load(writeConfig("$tmp/d.json", ['api_url' => 'http://commons.wikimedia.org/w/api.php'] + $good)), 'plain http');
    $example = json_decode(file_get_contents(__DIR__ . '/../../docs/publisher-config.example.json'), true);
    same(true, is_array($example), 'the example is JSON');
    same(null, Config::load(writeConfig("$tmp/e.json", $example)), 'placeholder values');
    $example['client_id'] = $example['client_secret'] = 'x';
    same('https://test.wikipedia.org/w/api.php', Config::load(writeConfig("$tmp/f.json", $example))->apiUrl);
});
test('nothing inside the web root is accepted for secrets', function () {
    same(true, Config::insideWebRoot(realpath(__DIR__)));
    same(false, Config::insideWebRoot(dirname(realpath(__DIR__ . '/../..'))));
});

// ---- Signing in ----
test('login uses PKCE, state and the fixed redirect address', function () use ($config, $now) {
    $session = [];
    $url = (new Publisher($config, new FakeHttp(), $now))->beginLogin($session);
    parse_str(parse_url($url, PHP_URL_QUERY), $q);
    same('https://meta.wikimedia.org/w/rest.php/oauth2/authorize', strtok($url, '?'));
    same('S256', $q['code_challenge_method']);
    same(rtrim(strtr(base64_encode(hash('sha256', $session['login']['verifier'], true)), '+/', '-_'), '='), $q['code_challenge']);
    same($session['login']['state'], $q['state']);
    same('https://interactive-svg.toolforge.org/api/callback.php', $q['redirect_uri']);
    lacks($session['login']['verifier'], $url);
    lacks('fake-secret', $url);
});
test('callback exchanges the code and starts a clean session', function () use ($config, $now) {
    $http = (new FakeHttp())
        ->will(200, ['access_token' => 'AT', 'refresh_token' => 'RT', 'expires_in' => 14400])
        ->will(200, ['username' => 'Ada']);
    $session = ['login' => ['state' => 'st', 'verifier' => 'ver', 'at' => $now], 'stash' => ['old' => []]];
    same('ok', (new Publisher($config, $http, $now))->finishLogin($session, ['state' => 'st', 'code' => 'co']));
    parse_str($http->requests[0]['body'], $sent);
    same(['authorization_code', 'co', 'ver', 'fake-id', 'fake-secret'],
        [$sent['grant_type'], $sent['code'], $sent['code_verifier'], $sent['client_id'], $sent['client_secret']]);
    same(true, in_array('Authorization: Bearer AT', $http->requests[1]['headers'], true));
    same('Ada', $session['user']);
    same([], $session['stash']);
    same($now + 14400, $session['tokens']['expires']);
    same(43, strlen($session['csrf']));
    same(false, isset($session['login']));
});
test('callback refuses a wrong, missing, late or reused state without any request', function () use ($config, $now) {
    foreach ([['state' => 'no', 'code' => 'c'], ['code' => 'c'], ['state' => ['st'], 'code' => 'c']] as $query) {
        $session = ['login' => ['state' => 'st', 'verifier' => 'v', 'at' => $now]];
        $publisher = new Publisher($config, new FakeHttp(), $now);
        same('failed', $publisher->finishLogin($session, $query));
        same('failed', $publisher->finishLogin($session, ['state' => 'st', 'code' => 'c']), 'second use');
    }
    $session = ['login' => ['state' => 'st', 'verifier' => 'v', 'at' => $now - 601]];
    same('failed', (new Publisher($config, new FakeHttp(), $now))->finishLogin($session, ['state' => 'st', 'code' => 'c']));
});
test('cancelling, a refused code and a dead network do not sign in', function () use ($config, $now) {
    $cases = [
        ['cancelled', new FakeHttp(), ['state' => 'st', 'error' => 'access_denied']],
        ['failed', (new FakeHttp())->will(400, ['error' => 'invalid_grant']), ['state' => 'st', 'code' => 'c']],
        ['failed', (new FakeHttp())->will(new TransportError()), ['state' => 'st', 'code' => 'c']],
    ];
    foreach ($cases as [$outcome, $http, $query]) {
        $session = ['login' => ['state' => 'st', 'verifier' => 'v', 'at' => $now]];
        same($outcome, (new Publisher($config, $http, $now))->finishLogin($session, $query));
        same(false, isset($session['user']));
    }
});
test('POSTs need a signed-in session and its CSRF value', function () {
    refuses(401, fn () => Publisher::checkCsrf([], 'c'));
    refuses(403, fn () => Publisher::checkCsrf(['user' => 'Ada', 'csrf' => 'c'], null));
    refuses(403, fn () => Publisher::checkCsrf(['user' => 'Ada', 'csrf' => 'c'], 'd'));
    Publisher::checkCsrf(['user' => 'Ada', 'csrf' => 'c'], 'c');
});

// ---- The SVG ----
test('clean drawings pass, with and without code', function () {
    same(false, SvgCheck::check(svg('<rect width="9" height="9"/><a href="#x"><image href="data:image/png;base64,AAAA"/></a>')));
    same(true, SvgCheck::check(svg(block("if (1 < 2) { isvg.on('rect', 'click', function () {}); }"))));
    same(true, SvgCheck::check('<?xml version="1.0" encoding="UTF-8"?>' . "\n" . svg(block("\n1\n", null, '1', 'self'))));
});
test('the block is found by its attribute, not its id, among other metadata', function () {
    $other = '<metadata id="isvg-behaviour"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"/></metadata>';
    same(false, SvgCheck::check(svg($other)));
    same(true, SvgCheck::check(svg($other . str_replace(' id="isvg-behaviour"', '', block('1')))));
});
test('code split around ]]> keeps its checksum', function () {
    $code = 'x = a[b[0]]>1;';
    $split = str_replace(']]>', ']]]]><![CDATA[>', $code);
    same(true, SvgCheck::check(svg(block($split, hash('sha256', $code)))));
});
test('everything executable is refused', function () {
    $bad = [
        '<script>1</script>', '<SCRIPT/>', '<x:script xmlns:x="http://www.w3.org/2000/svg"/>', '<h:script xmlns:h="http://www.w3.org/1999/xhtml"/>',
        '<rect onclick="1"/>', '<rect ONLOAD="1"/>', '<a href="javascript:1"/>', '<a xlink:href=" java&#10;script:1"/>',
        '<a href="data:text/html,x"/>', '<use href="data:image/svg+xml,x"/>', '<set attributeName="onclick" to="1"/>',
        '<animate attributeName="href" values="#a;javascript:1"/>', '<foreignObject><iframe xmlns="http://www.w3.org/1999/xhtml"/></foreignObject>',
    ];
    foreach ($bad as $inside) {
        try {
            refuses(422, fn () => SvgCheck::check(svg($inside)));
        } catch (Exception $e) {
            throw new Exception("$inside: " . $e->getMessage());
        }
    }
});
test('broken, foreign, non-UTF-8 and entity-declaring files are refused', function () {
    $entity = '<!DOCTYPE svg [<!ENTITY x SYSTEM "file:///etc/passwd">]>';
    $bad = ['', '<svg', '<html/>', '<svg/>', svg('', $entity), svg('&x;', $entity), svg('', '<!DOCTYPE svg [<!ENTITY s "1">]>'),
        svg('', '<?xml-stylesheet href="https://example.org/x.css"?>'), svg("\xff"),
        '<?xml version="1.0" encoding="UTF-7"?>' . svg(), mb_convert_encoding(svg(), 'UTF-16')];
    foreach ($bad as $i => $file) {
        try {
            refuses(422, fn () => SvgCheck::check($file));
        } catch (Exception $e) {
            throw new Exception("case $i: " . $e->getMessage());
        }
    }
    refuses(413, fn () => SvgCheck::check(str_repeat(' ', SvgCheck::MAX_BYTES + 1)));
});
test('harmless instructions pass, and one element cannot have endless attributes', function () {
    same(false, SvgCheck::check(svg('<?xpacket begin="x"?><g a="1" b = \'2\'/>')));
    $many = fn (int $n) => implode(' ', array_map(fn ($i) => "a$i=\"$i\"", range(1, $n)));
    same(false, SvgCheck::check(svg('<g ' . $many(SvgCheck::MAX_ATTRIBUTES) . '/>')));
    refuses(422, fn () => SvgCheck::check(svg('<g ' . $many(SvgCheck::MAX_ATTRIBUTES + 1) . '/>')));
    same(false, SvgCheck::check(svg(str_repeat('<g a="1" b="2"/>', 5000)))); // many, but on many elements
    // Attributes that the DOCTYPE would add to each <g>, behind every way to hide the DOCTYPE.
    $defaults = '<!DOCTYPE svg SYSTEM ">" [<!ATTLIST g ' . implode(' ', array_map(fn ($i) => "a$i CDATA '1'", range(1, 80000))) . '>]>';
    foreach (['', '<!-- <!DOCTYPE svg> - -->', "<?xml version='1.0'?>\n<?a ? <!DOCTYPE ?>", "\xEF\xBB\xBF"] as $before) {
        $start = hrtime(true);
        refuses(422, fn () => SvgCheck::check($before . $defaults . svg('<g/>')));
        same(true, hrtime(true) - $start < 3e9, 'declared attributes are refused within 3 s');
    }
    foreach (['<?xml version="1.0" encoding="UTF-7"?>', "<?xml version='1.0'\nencoding = 'utf-7' ?>", '<?xml encoding="UTF-7" version="1.0"?>', "\xEF\xBB\xBF<?xml version=\"1.0\" encoding=\"UTF-7\"?>"] as $declaration) {
        $hidden = str_replace(['<!', '[', '"'], ['+ADwAIQ-', '+AFs-', '+ACI-'], $defaults);
        $start = hrtime(true);
        refuses(422, fn () => SvgCheck::check($declaration . $hidden . svg('<g/>')));
        same(true, hrtime(true) - $start < 1e9, 'another encoding cannot hide them');
    }
    foreach (['<?xml version="1.0"?>', "<?xml version='1.0' encoding='utf-8' standalone='no'?>\n"] as $declaration) {
        same(false, SvgCheck::check($declaration . svg()));
    }
    same(false, SvgCheck::check(svg('<text>[1]</text>', '<!-- a - b --><!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "http://www.w3.org/Graphics/SVG/1.1/DTD/svg11.dtd">')));
    foreach (['<g ' . $many(500000) . '/>', str_repeat('<', 9000000), '<g ' . str_repeat('a="', 3000000), str_repeat("<g a='", 1500000), '<g' . str_repeat(' ', 9000000)] as $i => $hostile) {
        $start = hrtime(true);
        refuses(422, fn () => SvgCheck::check(svg($hostile)));
        same(true, hrtime(true) - $start < 3e9, "hostile $i is refused within 3 s");
    }
});
test('damaged, doubled or oversized behaviour blocks are refused', function () {
    refuses(422, fn () => SvgCheck::check(svg(block('1', hash('sha256', '2')))));
    refuses(422, fn () => SvgCheck::check(svg(block('1') . block('2'))));
    refuses(422, fn () => SvgCheck::check(svg(block('1', null, '2'))));
    refuses(422, fn () => SvgCheck::check(svg(block('1', null, '1', 'always'))));
    refuses(422, fn () => SvgCheck::check(svg(str_replace('<![CDATA[1]]>', '1<g/>', block('1')))));
    refuses(422, fn () => SvgCheck::check(svg(block(str_repeat('a', SvgCheck::MAX_CODE_BYTES + 1)))));
});

// ---- File name and wikitext ----
test('file names are made safe', function () {
    foreach ([
        'my_drawing.svg' => 'My drawing.svg',
        'File:clock.SVG' => 'Clock.svg',
        '../../etc/passwd' => 'Etc-passwd.svg',
        'a[[b]]{{c}}|d#e<f>' => 'A-b-c-d-e-f.svg',
        "line\nbreak  twice.svg" => 'Line break twice.svg',
        'élan.svg' => 'Élan.svg',
        '100%25  &amp; ~~~~.svg' => '100-25 -amp;.svg',
    ] as $in => $out) {
        same($out, FilePage::fileName($in), $in);
    }
    refuses(422, fn () => FilePage::fileName('.svg'));
    refuses(422, fn () => FilePage::fileName(str_repeat('é', 130)));
    refuses(422, fn () => FilePage::fileName("\xff.svg"));
});
test('the file page has the template, licence, categories and the notice', function () {
    $page = FilePage::wikitext('Ada', "Two\nlines", '2026-12-01', 'cc0', ['Category:clocks', 'interactive SVG', '', 'Clocks'], true);
    contains("|description=Two<br>lines<br><br>This file carries readable JavaScript code", $page);
    contains('https://interactive-svg.toolforge.org/ runs the code in a sandbox.', $page);
    contains("|date=2026-12-01\n|source={{own}}\n|author=[[User:Ada|Ada]]\n", $page);
    contains('{{self|cc-zero}}', $page);
    same(1, substr_count($page, '[[Category:Interactive SVG]]'));
    same(1, substr_count($page, '[[Category:Clocks]]'));
    same(2, substr_count($page, '[[Category:'));
    contains("[[Category:Clocks: 2/3]]\n", FilePage::wikitext('Ada', 'x', '2026-12-01', 'cc0', ['Clocks: 2/3'], false));
    lacks('JavaScript', FilePage::wikitext('Ada', 'x', '2026-12-01', 'cc-by-4.0', [], false));
});
test('typed text cannot become markup', function () {
    $evil = "{{delete}} [[User:X|y]] <script> <!-- '''b''' ~~~~ __NOTOC__ |source=x }} https://evil.example ISBN 1234567890 &lt;";
    $safe = FilePage::escape($evil);
    foreach (['{', '}', '[', ']', '<', '>', '|', '=', '~', '_', "''", '://', 'ISBN 1', '&lt;'] as $markup) {
        lacks($markup, $safe);
    }
    same($evil, html_entity_decode($safe, ENT_QUOTES | ENT_HTML5, 'UTF-8'), 'what readers see');
    same("It's a cat, naïve (90%)", FilePage::escape("It's a cat, naïve (90%)"));
});
test('form values are checked', function () {
    $page = fn (string $d, string $date, string $l, array $c = []) => fn () => FilePage::wikitext('Ada', $d, $date, $l, $c, false);
    refuses(422, $page('  ', '2026-12-01', 'cc0'));
    refuses(422, $page('x', '2026-02-30', 'cc0'));
    refuses(422, $page('x', '{{x}}', 'cc0'));
    refuses(422, $page('x', '2026-12-01', 'cc-by-nc-4.0'));
    foreach (['A]] {{x}}', 'A|B', "A\nB]]", 'A#B', ['x'], '~~~~', 'A&#93;B'] as $category) {
        refuses(422, $page('x', '2026-12-01', 'cc0', [$category]));
    }
    refuses(422, $page('x', '2026-12-01', 'cc0', array_map(strval(...), range(1, 30))));
});

// ---- Stash ----
test('stash uploads as the author, never overriding warnings', function () use ($config, $now) {
    $http = (new FakeHttp())->will(200, TOKEN)->will(200, ['upload' => ['result' => 'Success', 'filekey' => 'KEY.svg']]);
    $session = signedIn($now);
    $out = (new Publisher($config, $http, $now))->stash($session, svg(block('1')), 'my_drawing.svg');
    same([true, 'My drawing.svg', [], null], [$out['ok'], $out['filename'], $out['warnings'], $out['error']]);
    same(['key' => 'KEY.svg', 'filename' => 'My drawing.svg', 'hasCode' => true], $session['stash'][$out['stash']]);
    lacks('KEY.svg', json_encode($out));
    $upload = $http->requests[1];
    same('https://commons.wikimedia.org/w/api.php', $upload['url']);
    same(true, in_array('Authorization: Bearer AT', $upload['headers'], true));
    foreach (["name=\"stash\"\r\n\r\n1\r\n", "name=\"assert\"\r\n\r\nuser\r\n", "name=\"token\"\r\n\r\nWIKI+\\\r\n", svg(block('1'))] as $part) {
        contains($part, $upload['body']);
    }
    lacks('ignorewarnings', $upload['body']);
});
test('stash shows warnings and leaves nothing to publish', function () use ($config, $now) {
    $http = (new FakeHttp())->will(200, TOKEN)
        ->will(200, ['upload' => ['result' => 'Warning', 'filekey' => 'K', 'warnings' => ['exists' => 'A.svg', 'duplicate' => ['B.svg'], 'new-one' => '<b>x</b>']]]);
    $session = signedIn($now);
    $out = (new Publisher($config, $http, $now))->stash($session, svg(), 'a.svg');
    same([false, null], [$out['ok'], $out['stash']]);
    same(['exists', 'duplicate', 'new-one'], array_column($out['warnings'], 'code'));
    contains('B.svg', $out['warnings'][1]['message']);
    lacks('<b>', $out['warnings'][2]['message']);
    same([], $session['stash']);
});
test('stash passes on the reason Commons gives', function () use ($config, $now) {
    $http = (new FakeHttp())->will(200, TOKEN)->will(200, ['errors' => [['code' => 'verification-error', 'text' => 'Found a script.']]]);
    $session = signedIn($now);
    contains('Found a script.', refuses(422, fn () => (new Publisher($config, $http, $now))->stash($session, svg(), 'a.svg')));
});
test('stash checks the file before any request', function () use ($config, $now) {
    $http = new FakeHttp();
    $session = signedIn($now);
    refuses(422, fn () => (new Publisher($config, $http, $now))->stash($session, svg('<script/>'), 'a.svg'));
    same([], $http->requests);
});

// ---- Tokens ----
test('an expiring token is refreshed first', function () use ($config, $now) {
    $http = (new FakeHttp())->will(200, ['access_token' => 'AT2', 'refresh_token' => 'RT2', 'expires_in' => 100])
        ->will(200, TOKEN)->will(200, ['upload' => ['result' => 'Success', 'filekey' => 'K']]);
    $session = signedIn($now, ['tokens' => ['access' => 'AT', 'refresh' => 'RT', 'expires' => $now + 10]]);
    (new Publisher($config, $http, $now))->stash($session, svg(), 'a.svg');
    contains('refresh_token=RT', $http->requests[0]['body']);
    same(true, in_array('Authorization: Bearer AT2', $http->requests[1]['headers'], true));
    same('RT2', $session['tokens']['refresh']);
});
test('a token Commons refuses is refreshed once', function () use ($config, $now) {
    $http = (new FakeHttp())->will(200, ['errors' => [['code' => 'mwoauth-invalid-authorization', 'text' => 'x']]])
        ->will(200, ['access_token' => 'AT2', 'expires_in' => 9999])
        ->will(200, TOKEN)->will(200, ['upload' => ['result' => 'Success', 'filekey' => 'K']]);
    $session = signedIn($now);
    same(true, (new Publisher($config, $http, $now))->stash($session, svg(), 'a.svg')['ok']);
    same(['AT2', 'RT'], [$session['tokens']['access'], $session['tokens']['refresh']]);
});
test('a refused refresh signs out; an outage does not', function () use ($config, $now) {
    $old = ['tokens' => ['access' => 'AT', 'refresh' => 'RT', 'expires' => 0]];
    $session = signedIn($now, $old);
    // Not an arrow function: those capture $session by value and would hide the sign-out.
    refuses(401, function () use ($config, $now, &$session) {
        (new Publisher($config, (new FakeHttp())->will(400, ['error' => 'invalid_grant']), $now))->stash($session, svg(), 'a.svg');
    });
    same([], $session);
    $session = signedIn($now, $old);
    refuses(502, fn () => (new Publisher($config, (new FakeHttp())->will(503), $now))->stash($session, svg(), 'a.svg'));
    same('Ada', $session['user']);
});

// ---- Publish ----
test('publish sends the stashed file and page text, once', function () use ($config, $now, $stashed) {
    $http = (new FakeHttp())->will(200, TOKEN)->will(200, ['upload' => ['result' => 'Success',
        'imageinfo' => ['descriptionurl' => 'https://commons.wikimedia.org/wiki/File:My_drawing.svg']]]);
    $session = signedIn($now, $stashed);
    $publisher = new Publisher($config, $http, $now);
    same(['ok' => true, 'page' => 'https://commons.wikimedia.org/wiki/File:My_drawing.svg', 'error' => null], $publisher->publish($session, form()));
    parse_str($http->requests[1]['body'], $sent);
    same(['upload', 'KEY.svg', 'My drawing.svg', 'user'], [$sent['action'], $sent['filekey'], $sent['filename'], $sent['assert']]);
    contains('[[Category:Clocks]]', $sent['text']);
    same(false, isset($sent['ignorewarnings']) || isset($sent['stash']));
    refuses(409, fn () => $publisher->publish($session, form()));
    same(2, count($http->requests));
});
test('publish refuses foreign stash ids, a new name and missing consent, without any request', function () use ($config, $now, $stashed) {
    $publisher = new Publisher($config, new FakeHttp(), $now);
    foreach ([[409, ['stash' => 'KEY.svg']], [409, ['stash' => ['S']]], [409, ['filename' => 'Other.svg']], [422, ['ownWork' => false]],
        [422, ['ownWork' => 'yes']], [422, ['license' => 'x']], [422, ['description' => null]]] as [$status, $change]) {
        $session = signedIn($now, $stashed);
        refuses($status, fn () => $publisher->publish($session, form($change)));
    }
});
test('publish reports late warnings and unknown outcomes, and keeps the stash', function () use ($config, $now, $stashed) {
    $cases = [
        [409, 'already exists', (new FakeHttp())->will(200, TOKEN)->will(200, ['upload' => ['result' => 'Warning', 'warnings' => ['exists' => 'x']]])],
        [502, 'may or may not', (new FakeHttp())->will(200, TOKEN)->will(new TransportError())],
        [502, 'may or may not', (new FakeHttp())->will(200, TOKEN)->will(504, '<html>')],
        [502, 'Nothing was published', (new FakeHttp())->will(new TransportError())],
    ];
    foreach ($cases as [$status, $text, $http]) {
        $session = signedIn($now, $stashed);
        contains($text, refuses($status, fn () => (new Publisher($config, $http, $now))->publish($session, form())));
        same(true, isset($session['stash']['S']));
        same(0, $http->left());
    }
});

echo "$passed passed, $failed failed\n";
exit($failed === 0 ? 0 : 1);
