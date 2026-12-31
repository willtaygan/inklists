<?php
declare(strict_types=1);
foreach (['HttpError', 'Db', 'Auth', 'Sync', 'Sharing', 'Snapshot', 'Mail'] as $class) {
    require_once __DIR__ . "/{$class}.php";
}
