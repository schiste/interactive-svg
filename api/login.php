<?php
declare(strict_types=1);

require __DIR__ . '/lib/web.php';

Web::start('GET');
$config = Config::load() ?? Web::backToPage('unavailable');
Web::session($config, true);
Web::redirect(Web::publisher($config)->beginLogin($_SESSION));
