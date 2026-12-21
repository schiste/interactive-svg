<?php
declare(strict_types=1);

require __DIR__ . '/lib/web.php';

Web::start('POST');
$config = Web::signedIn();
$file = $_FILES['file'] ?? null;
$status = $file['error'] ?? null;
// Over post_max_size, PHP drops the whole body and $_FILES is empty.
if ($status === UPLOAD_ERR_INI_SIZE || ($file === null && (int) ($_SERVER['CONTENT_LENGTH'] ?? 0) > SvgCheck::MAX_BYTES)
    || (is_int($file['size'] ?? null) && $file['size'] > SvgCheck::MAX_BYTES)) {
    throw new PublisherError('The file is larger than 10 MB.', 413);
}
if ($status !== UPLOAD_ERR_OK || !is_uploaded_file($file['tmp_name']) || !is_string($_POST['filename'] ?? null)) {
    throw new PublisherError('The file did not arrive. Try again.');
}
if (!preg_match('/\.svg$/iD', $file['name'])) {
    throw new PublisherError('Only .svg files are accepted.', 415);
}
$svg = file_get_contents($file['tmp_name']);
Web::json(Web::publisher($config)->stash($_SESSION, (string) $svg, $_POST['filename']));
