<?php

declare(strict_types=1);

namespace App\Core;

final class Config
{
    private static ?array $env = null;

    public static function load(?string $envPath = null): void
    {
        if (self::$env !== null) {
            return;
        }
        $data = [];
        $path = $envPath ?? dirname(__DIR__, 2) . '/.env';
        if (is_file($path) && is_readable($path)) {
            $lines = file($path, FILE_IGNORE_NEW_LINES | FILE_SKIP_EMPTY_LINES) ?: [];
            foreach ($lines as $line) {
                $trimmed = trim($line);
                if ($trimmed === '' || str_starts_with($trimmed, '#')) {
                    continue;
                }
                $eqPos = strpos($trimmed, '=');
                if ($eqPos === false) {
                    continue;
                }
                $key = trim(substr($trimmed, 0, $eqPos));
                $val = trim(substr($trimmed, $eqPos + 1));
                if (
                    (str_starts_with($val, '"') && str_ends_with($val, '"')) ||
                    (str_starts_with($val, "'") && str_ends_with($val, "'"))
                ) {
                    $val = substr($val, 1, -1);
                }
                $data[$key] = $val;
            }
        }
        self::$env = $data;
    }

    public static function get(string $key, ?string $default = null): ?string
    {
        self::load();
        $fromEnv = getenv($key);
        if ($fromEnv !== false && $fromEnv !== '') {
            return (string) $fromEnv;
        }
        if (isset($_ENV[$key]) && $_ENV[$key] !== '') {
            return (string) $_ENV[$key];
        }
        return self::$env[$key] ?? $default;
    }

    public static function int(string $key, int $default): int
    {
        $v = self::get($key);
        return $v !== null && is_numeric($v) ? (int) $v : $default;
    }

    public static function bool(string $key, bool $default = false): bool
    {
        $v = self::get($key);
        if ($v === null) {
            return $default;
        }
        return in_array(strtolower($v), ['1', 'true', 'yes', 'on'], true);
    }

    public static function allowedOrigins(): array
    {
        $raw = self::get('CORS_ALLOWED_ORIGINS', '');
        if (!$raw) {
            return [];
        }
        return array_values(array_filter(array_map('trim', explode(',', $raw))));
    }

    public static function uploadStorageDir(): string
    {
        $configured = self::get('UPLOAD_STORAGE_DIR', '../storage/uploads') ?? '../storage/uploads';
        if (str_starts_with($configured, '/')) {
            return rtrim($configured, '/');
        }
        return rtrim(dirname(__DIR__, 2) . '/' . $configured, '/');
    }
}
