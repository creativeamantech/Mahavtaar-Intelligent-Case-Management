<?php

declare(strict_types=1);

namespace App\Controllers;

use App\Core\Audit;
use App\Core\Database;
use App\Core\Response;
use App\Core\Security;
use App\Core\Time;
use PDO;
use Throwable;

final class AuthController
{
    private const DEFAULT_RELEASE_REASONS = [
        'Customer not contactable',
        'Wrong contact details',
        'Customer shifted',
        'Customer dispute',
        'Dealer issue',
        'Fraud concern',
        'Customer unavailable',
        'Repeated unsuccessful attempts',
        'Other',
    ];

    public static function status(PDO $pdo): never
    {
        $userCount = (int) $pdo->query('SELECT COUNT(*) FROM users')->fetchColumn();
        $org = $pdo->query('SELECT id, name, is_demo FROM organizations LIMIT 1')->fetch();
        Response::json([
            'needsFirstAdminSetup' => $userCount === 0,
            'organizationName' => $org ? (string) $org['name'] : null,
            'isDemo' => $org ? (bool) $org['is_demo'] : false,
        ]);
    }

    public static function bootstrapAdmin(PDO $pdo): never
    {
        $ip = $_SERVER['REMOTE_ADDR'] ?? 'unknown';
        if (!Security::checkRateLimit('bootstrap_admin', $ip, 10, 60)) {
            Response::error('Too many setup attempts. Please wait one minute.', 429);
        }

        $body = Response::jsonBody();
        $cleanOrg = trim((string) ($body['organizationName'] ?? 'Mahavtaar Enterprises'));
        $cleanCode = strtoupper((string) preg_replace('/[^A-Z0-9_]/', '_', strtoupper(trim((string) ($body['organizationCode'] ?? 'MAHAVTAAR')))));
        $cleanName = trim((string) ($body['name'] ?? ''));
        $cleanEmail = strtolower(trim((string) ($body['email'] ?? '')));
        $cleanPassword = (string) ($body['password'] ?? '');
        $mobile = isset($body['mobileNumber']) && trim((string) $body['mobileNumber']) !== '' ? trim((string) $body['mobileNumber']) : null;
        $city = isset($body['city']) && trim((string) $body['city']) !== '' ? trim((string) $body['city']) : null;

        if ($cleanName === '' || $cleanEmail === '' || !filter_var($cleanEmail, FILTER_VALIDATE_EMAIL)) {
            Response::error('Valid admin name and email address are required.', 400);
        }
        if (strlen($cleanPassword) < 8) {
            Response::error('Password must be at least 8 characters long.', 400);
        }

        $result = Database::transaction(function (PDO $db) use ($cleanOrg, $cleanCode, $cleanName, $cleanEmail, $cleanPassword, $mobile, $city, $ip) {
            $existing = (int) $db->query('SELECT COUNT(*) FROM users FOR UPDATE')->fetchColumn();
            if ($existing > 0) {
                return null;
            }
            $nowDb = Time::nowUtcDb();
            $db->prepare('INSERT INTO organizations (name, code, is_demo, created_at, updated_at) VALUES (?, ?, 0, ?, ?)')
                ->execute([$cleanOrg, $cleanCode ?: 'MAHAVTAAR', $nowDb, $nowDb]);
            $orgId = (int) $db->lastInsertId();

            $db->prepare(
                "INSERT INTO users (organization_id, name, email, password_hash, role_code, mobile_number, city, is_active, created_at, updated_at)
                 VALUES (?, ?, ?, ?, 'MANAGEMENT', ?, ?, 1, ?, ?)"
            )->execute([$orgId, $cleanName, $cleanEmail, Security::hashPassword($cleanPassword), $mobile, $city, $nowDb, $nowDb]);
            $userId = (int) $db->lastInsertId();

            $db->prepare(
                "INSERT INTO system_settings (organization_id, setting_key, setting_value_json, updated_by, updated_at)
                 VALUES (?, 'release_reasons', ?, ?, ?)"
            )->execute([$orgId, json_encode(self::DEFAULT_RELEASE_REASONS), $userId, $nowDb]);

            Audit::record($db, $orgId, null, $userId, 'MANAGEMENT', 'FIRST_ADMIN_BOOTSTRAP', 'user', $userId, null, ['email' => $cleanEmail, 'organizationName' => $cleanOrg], $ip, $_SERVER['HTTP_X_REQUEST_ID'] ?? null);

            $session = Security::createSession($db, $userId, $ip, $_SERVER['HTTP_USER_AGENT'] ?? null);
            return [
                'token' => $session['token'],
                'expiresAt' => $session['expiresAt'],
                'user' => [
                    'id' => $userId,
                    'organization_id' => $orgId,
                    'organization_name' => $cleanOrg,
                    'is_demo' => false,
                    'name' => $cleanName,
                    'email' => $cleanEmail,
                    'role_code' => 'MANAGEMENT',
                    'mobile_number' => $mobile,
                    'city' => $city,
                ],
                'clients' => [],
            ];
        });

        if ($result === null) {
            Response::error('Initial administrator is already configured. Please sign in.', 409);
        }
        Response::json($result, 201);
    }

    public static function login(PDO $pdo): never
    {
        $ip = $_SERVER['REMOTE_ADDR'] ?? 'unknown';
        $body = Response::jsonBody();
        $email = strtolower(trim((string) ($body['email'] ?? '')));
        $password = (string) ($body['password'] ?? '');

        if (!Security::checkRateLimit('login', $ip . '|' . $email, 20, 60)) {
            Response::error('Too many login attempts. Please wait one minute.', 429);
        }
        if ($email === '' || $password === '') {
            Response::error('Email and password are required.', 400);
        }

        $stmt = $pdo->prepare(
            'SELECT u.id, u.organization_id, u.name, u.email, u.password_hash, u.role_code,
                    u.mobile_number, u.city, u.is_active, o.name AS organization_name, o.is_demo
             FROM users u
             JOIN organizations o ON o.id = u.organization_id
             WHERE u.email = ?'
        );
        $stmt->execute([$email]);
        $row = $stmt->fetch();

        if (!$row || !Security::verifyPassword($password, (string) $row['password_hash'])) {
            Response::error('Invalid email or password.', 401);
        }
        if (!(int) $row['is_active']) {
            Response::error('Your account has been deactivated by Management.', 403);
        }

        $session = Security::createSession($pdo, (int) $row['id'], $ip, $_SERVER['HTTP_USER_AGENT'] ?? null);
        $user = [
            'id' => (int) $row['id'],
            'organization_id' => (int) $row['organization_id'],
            'organization_name' => (string) $row['organization_name'],
            'is_demo' => (bool) $row['is_demo'],
            'name' => (string) $row['name'],
            'email' => (string) $row['email'],
            'role_code' => (string) $row['role_code'],
            'mobile_number' => $row['mobile_number'],
            'city' => $row['city'],
        ];

        $clients = self::fetchAuthorizedClients($pdo, $user);
        Audit::record($pdo, $user['organization_id'], null, $user['id'], $user['role_code'], 'USER_LOGIN', 'user', $user['id'], null, null, $ip, null);

        Response::json([
            'token' => $session['token'],
            'expiresAt' => $session['expiresAt'],
            'user' => $user,
            'clients' => $clients,
        ]);
    }

    public static function logout(PDO $pdo, array $user): never
    {
        $token = Security::extractBearerToken();
        if ($token) {
            Security::revokeSession($pdo, $token);
        }
        Audit::record($pdo, $user['organization_id'], null, $user['id'], $user['role_code'], 'USER_LOGOUT', 'user', $user['id'], null, null, $_SERVER['REMOTE_ADDR'] ?? null, null);
        Response::json(['ok' => true]);
    }

    public static function me(PDO $pdo, array $user): never
    {
        Response::json([
            'user' => $user,
            'clients' => self::fetchAuthorizedClients($pdo, $user),
        ]);
    }

    public static function changePassword(PDO $pdo, array $user): never
    {
        if (!Security::checkRateLimit('change_password', (string) $user['id'], 10, 60)) {
            Response::error('Too many password update attempts. Please wait one minute.', 429);
        }
        $body = Response::jsonBody();
        $currentPassword = (string) ($body['currentPassword'] ?? '');
        $newPassword = (string) ($body['newPassword'] ?? '');

        if ($currentPassword === '' || strlen($newPassword) < 8) {
            Response::error('Current password and a new password (min 8 chars) are required.', 400);
        }
        if ($currentPassword === $newPassword) {
            Response::error('New password must be different from your current password.', 400);
        }

        $stmt = $pdo->prepare('SELECT password_hash FROM users WHERE id = ? AND organization_id = ?');
        $stmt->execute([$user['id'], $user['organization_id']]);
        $row = $stmt->fetch();
        if (!$row || !Security::verifyPassword($currentPassword, (string) $row['password_hash'])) {
            Response::error('Current password is incorrect.', 401);
        }

        $currentToken = Security::extractBearerToken();
        Database::transaction(function (PDO $db) use ($user, $newPassword, $currentToken) {
            $nowDb = Time::nowUtcDb();
            $db->prepare('UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?')
                ->execute([Security::hashPassword($newPassword), $nowDb, $user['id']]);
            Security::revokeAllUserSessions($db, $user['id'], $currentToken);
            Audit::record($db, $user['organization_id'], null, $user['id'], $user['role_code'], 'PASSWORD_CHANGED', 'user', $user['id'], null, null, $_SERVER['REMOTE_ADDR'] ?? null, null);
        });

        Response::json(['ok' => true]);
    }

    private static function fetchAuthorizedClients(PDO $pdo, array $user): array
    {
        $clientIds = Security::getAuthorizedClientIds($pdo, $user);
        if (count($clientIds) === 0) {
            return [];
        }
        $ph = Database::placeholders($clientIds);
        $stmt = $pdo->prepare("SELECT id, name, code, contact_email, is_active FROM clients WHERE id IN ({$ph}) ORDER BY name ASC");
        $stmt->execute($clientIds);
        return $stmt->fetchAll();
    }
}
