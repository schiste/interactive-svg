<?php
declare(strict_types=1);

require __DIR__ . '/lib/web.php';

Web::start('POST');
Web::signedIn();
Web::endSession();
Web::json(['ok' => true]);
