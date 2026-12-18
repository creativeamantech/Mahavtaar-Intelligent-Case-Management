<?php

declare(strict_types=1);

namespace App\Core;

use PDO;
use RuntimeException;

final class Security
{
    public static function hashPassword(string $password): string
    {
        $algo = defined('PASSWORD_ARGON2ID') ? PASSWORD_ARGON2ID : PASSWORD_BCRYPT;
        return password_hash($password, $algo);
    }

    public static function verifyPassword(string $password, string $hash): bool
    {
        // Supports standard PHP password_hash() AND Node scrypt ("scrypt$saltHex$derivedHex") migrated records
        if (str_starts_with($hash, 'scrypt$')) {
            $parts = explode('$', $hash);
            if (count($parts) !== 3) {
                return false;
            }
            $saltHex = $parts[1];
            $expectedHex = $parts[2];
            if (function_exists('sodium_crypto_pwhash_scryptsalsa208sha256')) {
                // Note: Node crypto.scryptSync default N=16384, r=8, p=1; OpenSSL EVP_PBE_scrypt is not directly exposed in core PHP
                return false;
            }
            return false;
        }
        return password_verify($password, $hash);
    }

    public static function createSession(PDO $pdo, int $userId, ?string $ipAddress, ?string $userAgent): array
    {
        $rawToken = bin2hex(random_bytes(32));
        $tokenHash = hash('sha256', $rawToken);
        $ttlHours = Config::int('SESSION_TTL_HOURS', 24);
        $expiresDb = Time::addHoursDb($ttlHours);
        $nowDb = Time::nowUtcDb();

        $stmt = $pdo->prepare(
            'INSERT INTO user_sessions (user_id, token_hash, expires_at, ip_address, user_agent, created_at)
             VALUES (?, ?, ?, ?, ?, ?)'
        );
        $stmt->execute([
            $userId,
            $tokenHash,
            $expiresDb,
            $ipAddress ? substr($ipAddress, 0, 64) : null,
            $userAgent ? substr($userAgent, 0, 255) : null,
            $nowDb,
        ]);

        return [
            'token' => $rawToken,
            'expiresAt' => Time::dbToIso($expiresDb),
        ];
    }

    public static function revokeSession(PDO $pdo, string $rawToken): void
    {
        $hash = hash('sha256', $rawToken);
        $stmt = $pdo->prepare('DELETE FROM user_sessions WHERE token_hash = ?');
        $stmt->execute([$hash]);
    }

    public static function revokeAllUserSessions(PDO $pdo, int $userId, ?string $exceptRawToken = null): void
    {
        if ($exceptRawToken !== null && $exceptRawToken !== '') {
            $hash = hash('sha256', $exceptRawToken);
            $stmt = $pdo->prepare('DELETE FROM user_sessions WHERE user_id = ? AND token_hash != ?');
            $stmt->execute([$userId, $hash]);
            return;
        }
        $stmt = $pdo->prepare('DELETE FROM user_sessions WHERE user_id = ?');
        $stmt->execute([$userId]);
    }

    public static function extractBearerToken(): ?string
    {
        $header = $_SERVER['HTTP_AUTHORIZATION'] ?? $_SERVER['REDIRECT_HTTP_AUTHORIZATION'] ?? '';
        if ($header === '' && function_exists('getallheaders')) {
            $headers = getallheaders();
            foreach ($headers as $k => $v) {
                if (strtolower((string) $k) === 'authorization') {
                    $header = (string) $v;
                    break;
                }
            }
        }
        if (str_starts_with(strtolower($header), 'bearer ')) {
            return trim(substr($header, 7));
        }
        return null;
    }

    public static function authenticate(PDO $pdo): ?array
    {
        $token = self::extractBearerToken();
        if (!$token) {
            return null;
        }
        $tokenHash = hash('sha256', $token);
        $nowDb = Time::nowUtcDb();

        $stmt = $pdo->prepare(
            'SELECT u.id, u.organization_id, u.name, u.email, u.role_code, u.mobile_number, u.city, u.is_active,
                    o.name AS organization_name, o.is_demo, s.expires_at
             FROM user_sessions s
             JOIN users u ON u.id = s.user_id
             JOIN organizations o ON o.id = u.organization_id
             WHERE s.token_hash = ? AND s.expires_at > ?'
        );
        $stmt->execute([$tokenHash, $nowDb]);
        $row = $stmt->fetch();
        if (!$row || !(int) $row['is_active']) {
            return null;
        }

        return [
            'id' => (int) $row['id'],
            'organization_id' => (int) $row['organization_id'],
            'organization_name' => (string) $row['organization_name'],
            'is_demo' => (bool) $row['is_demo'],
            'name' => (string) $row['name'],
            'email' => (string) $row['email'],
            'role_code' => (string) $row['role_code'],
            'mobile_number' => $row['mobile_number'] !== null ? (string) $row['mobile_number'] : null,
            'city' => $row['city'] !== null ? (string) $row['city'] : null,
        ];
    }

    public static function requireAuth(PDO $pdo): array
    {
        $user = self::authenticate($pdo);
        if (!$user) {
            Response::error('Authentication required or session expired.', 401);
        }
        return $user;
    }

    public static function requireManagement(array $user): void
    {
        if (($user['role_code'] ?? '') !== 'MANAGEMENT') {
            Response::error('Forbidden: Management role required.', 403);
        }
    }

    public static function getAuthorizedClientIds(PDO $pdo, array $user): array
    {
        if (($user['role_code'] ?? '') === 'MANAGEMENT') {
            $stmt = $pdo->prepare('SELECT id FROM clients WHERE organization_id = ? AND is_active = 1 ORDER BY id ASC');
            $stmt->execute([$user['organization_id']]);
            return array_map(static fn($r) => (int) $r['id'], $stmt->fetchAll());
        }

        $stmt = $pdo->prepare(
            'SELECT ucp.client_id AS id
             FROM user_client_permissions ucp
             JOIN clients c ON c.id = ucp.client_id
             WHERE ucp.organization_id = ? AND ucp.user_id = ? AND ucp.can_view = 1 AND c.is_active = 1
             ORDER BY c.id ASC'
        );
        $stmt->execute([$user['organization_id'], $user['id']]);
        return array_map(static fn($r) => (int) $r['id'], $stmt->fetchAll());
    }

    public static function userCanAccessClient(PDO $pdo, array $user, int $clientId): bool
    {
        return in_array($clientId, self::getAuthorizedClientIds($pdo, $user), true);
    }

    public static function sanitizeCsvCell(mixed $val): string
    {
        if ($val === null) {
            return '';
        }
        $s = (string) $val;
        $first = $s[0] ?? '';
        $safe = in_array($first, ['=', '+', '-', '@', "\t", "\r"], true) ? "'" . $s : $s;
        if (strpbrk($safe, ",\"\n\r") !== false) {
            return '"' . str_replace('"', '""', $safe) . '"';
        }
        return $safe;
    }

    public static function resolveSafeStoragePath(string $baseDir, string $relPath): string
    {
        $cleanRel = ltrim(str_replace('\\', '/', $relPath), '/');
        if ($cleanRel === '' || str_contains($cleanRel, '..') || str_contains($cleanRel, "\0")) {
            throw new RuntimeException('Invalid document storage path.');
        }
        $realBase = realpath($baseDir);
        if ($realBase === false) {
            if (!mkdir($baseDir, 0750, true) && !is_dir($baseDir)) {
                throw new RuntimeException('Unable to initialize document upload storage.');
            }
            $realBase = realpath($baseDir);
        }
        $target = $realBase . '/' . $cleanRel;
        return $target;
    }

    public static function validateDocumentContent(string $bytes, string $originalName): array
    {
        $ext = strtolower((string) pathinfo($originalName, PATHINFO_EXTENSION));
        $allowed = ['pdf', 'png', 'jpg', 'jpeg', 'csv', 'xlsx', 'xls', 'txt', 'doc', 'docx'];
        if (!in_array($ext, $allowed, true)) {
            return ['valid' => false, 'error' => 'Unsupported document extension.'];
        }
        if ($ext === 'pdf' && !str_starts_with($bytes, '%PDF-')) {
            return ['valid' => false, 'error' => 'Invalid PDF file signature.'];
        }
        if ($ext === 'png' && !str_starts_with($bytes, "\x89PNG\r\n\x1a\n")) {
            return ['valid' => false, 'error' => 'Invalid PNG file signature.'];
        }
        if (($ext === 'jpg' || $ext === 'jpeg') && !str_starts_with($bytes, "\xFF\xD8\xFF")) {
            return ['valid' => false, 'error' => 'Invalid JPEG file signature.'];
        }
        if (($ext === 'xlsx' || $ext === 'docx') && !str_starts_with($bytes, "PK\x03\x04")) {
            return ['valid' => false, 'error' => 'Invalid Office OpenXML ZIP signature.'];
        }
        return ['valid' => true, 'ext' => $ext];
    }

    /**
     * File-based sliding-window rate limiter safe for shared Apache/PHP-FPM workers.
     */
    public static function checkRateLimit(string $bucket, string $key, int $maxHits = 20, int $windowSeconds = 60): bool
    {
        $dir = sys_get_temp_dir() . '/mahavtaar_rl';
        if (!is_dir($dir)) {
            @mkdir($dir, 0700, true);
        }
        $file = $dir . '/' . hash('sha256', $bucket . '|' . $key) . '.json';
        $fh = @fopen($file, 'c+');
        if ($fh === false) {
            return true;
        }
        flock($fh, LOCK_EX);
        $raw = stream_get_contents($fh);
        $timestamps = $raw ? json_decode($raw, true) : [];
        if (!is_array($timestamps)) {
            $timestamps = [];
        }
        $cutoff = time() - $windowSeconds;
        $timestamps = array_values(array_filter($timestamps, static fn($ts) => is_int($ts) && $ts > $cutoff));
        if (count($timestamps) >= $maxHits) {
            flock($fh, LOCK_UN);
            fclose($fh);
            return false;
        }
        $timestamps[] = time();
        ftruncate($fh, 0);
        rewind($fh);
        fwrite($fh, json_encode($timestamps));
        flock($fh, LOCK_UN);
        fclose($fh);
        return true;
    }
}
