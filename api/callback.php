<?php
declare(strict_types=1);

require __DIR__ . '/lib/web.php';

Web::start('GET');
$config = Config::load() ?? Web::backToPage('unavailable');
if (!Web::session($config, false)) {
    Web::backToPage('failed');
}
$outcome = Web::publisher($config)->finishLogin($_SESSION, $_GET);
if ($outcome === 'ok') {
    $_SESSION['seen'] = time();
    session_regenerate_id(true); // the id from before sign-in must not be worth anything
}
Web::backToPage($outcome);
