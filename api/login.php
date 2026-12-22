<?php
declare(strict_types=1);

require __DIR__ . '/lib/web.php';

Web::start('GET');
$config = Config::load() ?? Web::backToPage('unavailable');
$pending = [];
$url = Web::publisher($config)->beginLogin($pending);
Web::keepLogin($pending['login']);
Web::redirect($url);
