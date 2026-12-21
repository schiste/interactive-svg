<?php
declare(strict_types=1);

require __DIR__ . '/lib/web.php';

Web::start('POST');
$config = Web::signedIn();
$raw = (string) file_get_contents('php://input', false, null, 0, 65537);
$input = strlen($raw) > 65536 ? null : json_decode($raw, true);
if (!is_array($input)) {
    throw new PublisherError('The form did not arrive. Try again.');
}
Web::json(Web::publisher($config)->publish($_SESSION, $input));
