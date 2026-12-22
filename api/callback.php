<?php
declare(strict_types=1);

require __DIR__ . '/lib/web.php';

Web::start('GET');
$config = Config::load() ?? Web::backToPage('unavailable');
$signIn = Web::takeLogin();
$outcome = Web::publisher($config)->finishLogin($signIn, $_GET);
if ($outcome === 'ok') {
    Web::session($config, true);
    session_regenerate_id(true); // an id from before this sign-in must not be worth anything
    $_SESSION = $signIn + ['seen' => time()];
}
Web::backToPage($outcome);
