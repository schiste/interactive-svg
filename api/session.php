<?php
declare(strict_types=1);

require __DIR__ . '/lib/web.php';

Web::start('GET');
$config = Config::load();
$user = $config !== null && Web::session($config, false) ? ($_SESSION['user'] ?? null) : null;
Web::json(['configured' => $config !== null, 'user' => $user, 'csrf' => $user === null ? null : $_SESSION['csrf']]);
