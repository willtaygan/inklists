<?php
declare(strict_types=1);
foreach (['HttpError', 'Db', 'Auth', 'Sync', 'Snapshot'] as $class) {
    require_once __DIR__ . "/{$class}.php";
}
