<?php

declare(strict_types=1);

namespace App\Controllers;

use App\Core\Audit;
use App\Core\Database;
use App\Core\Money;
use App\Core\Response;
use App\Core\Security;
use App\Core\Time;
use PDO;

final class ClientsUsersController
{
    public static function listClients(PDO $pdo, array $user): never
    {
        $ids = Security::getAuthorizedClientIds($pdo, $user);
        if (count($ids) === 0) {
            Response::json(['clients' => []]);
        }
        $ph = Database::placeholders($ids);
        $ownerFilter = $user['role_code'] === 'EMPLOYEE' ? 'AND c2.current_owner_id = ?' : '';
        $params = $ids;
        if ($user['role_code'] === 'EMPLOYEE') {
            $params[] = $user['id'];
        }

        $stmt = $pdo->prepare(
            "SELECT cl.id, cl.organization_id, cl.name, cl.code, cl.contact_email, cl.is_active, cl.created_at,
                    COUNT(c2.id) AS total_cases,
                    COALESCE(SUM(c2.principal_outstanding), 0) AS total_pos_decimal
             FROM clients cl
             LEFT JOIN cases c2 ON c2.client_id = cl.id {$ownerFilter}
             WHERE cl.id IN ({$ph})
             GROUP BY cl.id
             ORDER BY cl.name ASC"
        );
        $stmt->execute($params);
        $rows = $stmt->fetchAll();
        foreach ($rows as &$r) {
            $r['total_cases'] = (int) $r['total_cases'];
            $r['total_pos_paise'] = Money::decimalToPaise($r['total_pos_decimal']);
            unset($r['total_pos_decimal']);
            $r['created_at'] = Time::dbToIso((string) $r['created_at']);
        }
        Response::json(['clients' => $rows]);
    }

    public static function createClient(PDO $pdo, array $user): never
    {
        Security::requireManagement($user);
        $body = Response::jsonBody();
        $name = trim((string) ($body['name'] ?? ''));
        $code = strtoupper((string) preg_replace('/[^A-Z0-9_]/', '_', strtoupper(trim((string) ($body['code'] ?? '')))));
        $email = isset($body['contact_email']) && trim((string) $body['contact_email']) !== '' ? trim((string) $body['contact_email']) : null;
        if ($name === '' || $code === '') {
            Response::error('Client name and code are required.', 400);
        }

        $orgId = (int) $user['organization_id'];
        $dup = $pdo->prepare('SELECT id FROM clients WHERE organization_id = ? AND code = ?');
        $dup->execute([$orgId, $code]);
        if ($dup->fetch()) {
            Response::error("Client code \"{$code}\" already exists in this organization.", 409);
        }

        $client = Database::transaction(function (PDO $db) use ($orgId, $name, $code, $email, $user) {
            $nowDb = Time::nowUtcDb();
            $db->prepare('INSERT INTO clients (organization_id, name, code, contact_email, is_active, created_at, updated_at) VALUES (?, ?, ?, ?, 1, ?, ?)')
                ->execute([$orgId, $name, $code, $email, $nowDb, $nowDb]);
            $clientId = (int) $db->lastInsertId();

            $db->prepare('INSERT IGNORE INTO user_client_permissions (organization_id, user_id, client_id, can_view, can_manage, created_at) VALUES (?, ?, ?, 1, 1, ?)')
                ->execute([$orgId, $user['id'], $clientId, $nowDb]);

            Audit::record($db, $orgId, $clientId, $user['id'], $user['role_code'], 'CLIENT_CREATED', 'client', $clientId, null, ['name' => $name, 'code' => $code, 'contactEmail' => $email], $_SERVER['REMOTE_ADDR'] ?? null, null);
            $s = $db->prepare('SELECT * FROM clients WHERE id = ?');
            $s->execute([$clientId]);
            return $s->fetch();
        });

        Response::json(['client' => $client], 201);
    }

    public static function updateClient(PDO $pdo, array $user, int $clientId): never
    {
        Security::requireManagement($user);
        $orgId = (int) $user['organization_id'];
        $stmt = $pdo->prepare('SELECT * FROM clients WHERE id = ? AND organization_id = ?');
        $stmt->execute([$clientId, $orgId]);
        $existing = $stmt->fetch();
        if (!$existing) {
            Response::error('Client not found.', 404);
        }
        $body = Response::jsonBody();
        $name = array_key_exists('name', $body) ? trim((string) $body['name']) : (string) $existing['name'];
        $email = array_key_exists('contact_email', $body)
            ? (trim((string) ($body['contact_email'] ?? '')) !== '' ? trim((string) $body['contact_email']) : null)
            : $existing['contact_email'];
        $isActive = array_key_exists('is_active', $body) ? (!empty($body['is_active']) ? 1 : 0) : (int) $existing['is_active'];
        if ($name === '') {
            Response::error('Client name cannot be empty.', 400);
        }
        $pdo->prepare('UPDATE clients SET name = ?, contact_email = ?, is_active = ?, updated_at = ? WHERE id = ?')
            ->execute([$name, $email, $isActive, Time::nowUtcDb(), $clientId]);
        Audit::record($pdo, $orgId, $clientId, $user['id'], $user['role_code'], 'CLIENT_UPDATED', 'client', $clientId, $existing, ['name' => $name, 'contactEmail' => $email, 'isActive' => $isActive]);
        $stmt = $pdo->prepare('SELECT * FROM clients WHERE id = ?');
        $stmt->execute([$clientId]);
        Response::json(['client' => $stmt->fetch()]);
    }

    public static function listExecutives(PDO $pdo, array $user): never
    {
        $orgId = (int) $user['organization_id'];
        $clientId = isset($_GET['clientId']) && $_GET['clientId'] !== '' ? (int) $_GET['clientId'] : null;

        $caseClientClause = $clientId ? 'AND c.client_id = ?' : '';
        $permClause = $clientId ? 'AND EXISTS (SELECT 1 FROM user_client_permissions ucp WHERE ucp.user_id = u.id AND ucp.client_id = ? AND ucp.can_view = 1)' : '';
        $params = [];
        if ($clientId) {
            $params[] = $clientId;
            $params[] = $clientId;
        }
        $params[] = $orgId;
        if ($clientId) {
            $params[] = $clientId;
        }

        $stmt = $pdo->prepare(
            "SELECT u.id, u.name, u.email, u.mobile_number, u.city, u.is_active,
                    COALESCE(ecs.max_active_cases, 250) AS max_active_cases,
                    COALESCE(ecs.max_active_pos, 25000000.00) AS max_active_pos_dec,
                    COALESCE(ecs.default_weight, 1.00) AS default_weight,
                    ecs.eligible_cities_json, ecs.eligible_buckets_json,
                    COUNT(DISTINCT CASE WHEN c.case_status IN ('Active', 'Release Requested') {$caseClientClause} THEN c.id END) AS active_cases,
                    COALESCE(SUM(CASE WHEN c.case_status IN ('Active', 'Release Requested') {$caseClientClause} THEN c.principal_outstanding ELSE 0 END), 0) AS active_pos_dec
             FROM users u
             LEFT JOIN executive_capacity_settings ecs ON ecs.user_id = u.id
             LEFT JOIN cases c ON c.current_owner_id = u.id AND c.organization_id = u.organization_id
             WHERE u.organization_id = ? AND u.role_code = 'EMPLOYEE' AND u.is_active = 1
             {$permClause}
             GROUP BY u.id
             ORDER BY u.name ASC"
        );
        $stmt->execute($params);
        $rows = $stmt->fetchAll();

        $isEmp = $user['role_code'] === 'EMPLOYEE';
        $executives = array_map(static function (array $r) use ($isEmp): array {
            if ($isEmp) {
                return ['id' => (int) $r['id'], 'name' => (string) $r['name'], 'city' => $r['city']];
            }
            return [
                'id' => (int) $r['id'],
                'name' => (string) $r['name'],
                'email' => (string) $r['email'],
                'mobile_number' => $r['mobile_number'],
                'city' => $r['city'],
                'is_active' => (int) $r['is_active'],
                'max_active_cases' => (int) $r['max_active_cases'],
                'max_active_pos_paise' => Money::decimalToPaise($r['max_active_pos_dec']),
                'default_weight' => (float) $r['default_weight'],
                'eligible_cities' => $r['eligible_cities_json'] ? json_decode((string) $r['eligible_cities_json'], true) : [],
                'eligible_buckets' => $r['eligible_buckets_json'] ? json_decode((string) $r['eligible_buckets_json'], true) : [],
                'active_cases' => (int) $r['active_cases'],
                'active_pos_paise' => Money::decimalToPaise($r['active_pos_dec']),
            ];
        }, $rows);

        Response::json(['executives' => $executives]);
    }

    public static function listUsers(PDO $pdo, array $user): never
    {
        Security::requireManagement($user);
        $orgId = (int) $user['organization_id'];
        $stmt = $pdo->prepare(
            "SELECT u.id, u.organization_id, u.name, u.email, u.role_code, u.mobile_number, u.city, u.is_active, u.created_at,
                    ecs.max_active_cases, ecs.max_active_pos, ecs.default_weight,
                    ecs.eligible_cities_json, ecs.eligible_buckets_json,
                    COUNT(DISTINCT CASE WHEN c.case_status IN ('Active', 'Release Requested') THEN c.id END) AS active_cases,
                    COALESCE(SUM(CASE WHEN c.case_status IN ('Active', 'Release Requested') THEN c.principal_outstanding ELSE 0 END), 0) AS active_pos_dec
             FROM users u
             LEFT JOIN executive_capacity_settings ecs ON ecs.user_id = u.id
             LEFT JOIN cases c ON c.current_owner_id = u.id AND c.organization_id = u.organization_id
             WHERE u.organization_id = ?
             GROUP BY u.id
             ORDER BY u.role_code DESC, u.name ASC"
        );
        $stmt->execute([$orgId]);
        $rows = $stmt->fetchAll();

        $pStmt = $pdo->prepare('SELECT user_id, client_id FROM user_client_permissions WHERE organization_id = ? AND can_view = 1');
        $pStmt->execute([$orgId]);
        $permMap = [];
        foreach ($pStmt->fetchAll() as $p) {
            $permMap[(int) $p['user_id']][] = (int) $p['client_id'];
        }

        $users = array_map(static fn(array $r): array => [
            'id' => (int) $r['id'],
            'organization_id' => (int) $r['organization_id'],
            'name' => (string) $r['name'],
            'email' => (string) $r['email'],
            'role_code' => (string) $r['role_code'],
            'mobile_number' => $r['mobile_number'],
            'city' => $r['city'],
            'is_active' => (bool) $r['is_active'],
            'created_at' => Time::dbToIso((string) $r['created_at']),
            'max_active_cases' => $r['max_active_cases'] !== null ? (int) $r['max_active_cases'] : 250,
            'max_active_pos_paise' => $r['max_active_pos'] !== null ? Money::decimalToPaise($r['max_active_pos']) : 2500000000,
            'default_weight' => $r['default_weight'] !== null ? (float) $r['default_weight'] : 1.0,
            'eligible_cities' => $r['eligible_cities_json'] ? json_decode((string) $r['eligible_cities_json'], true) : [],
            'eligible_buckets' => $r['eligible_buckets_json'] ? json_decode((string) $r['eligible_buckets_json'], true) : [],
            'active_cases' => (int) $r['active_cases'],
            'active_pos_paise' => Money::decimalToPaise($r['active_pos_dec']),
            'client_ids' => $permMap[(int) $r['id']] ?? [],
        ], $rows);

        Response::json(['users' => $users]);
    }

    public static function createUser(PDO $pdo, array $user): never
    {
        Security::requireManagement($user);
        $body = Response::jsonBody();
        $name = trim((string) ($body['name'] ?? ''));
        $email = strtolower(trim((string) ($body['email'] ?? '')));
        $password = (string) ($body['password'] ?? '');
        $roleCode = ($body['role_code'] ?? '') === 'MANAGEMENT' ? 'MANAGEMENT' : 'EMPLOYEE';
        if ($name === '' || $email === '' || !filter_var($email, FILTER_VALIDATE_EMAIL)) {
            Response::error('Valid name and email address are required.', 400);
        }
        if (strlen($password) < 8) {
            Response::error('Password must be at least 8 characters long.', 400);
        }

        $dup = $pdo->prepare('SELECT id FROM users WHERE email = ?');
        $dup->execute([$email]);
        if ($dup->fetch()) {
            Response::error('A user with this email already exists.', 409);
        }

        $orgId = (int) $user['organization_id'];
        $maxPosPaise = isset($body['max_active_pos']) ? (Money::parseToPaise($body['max_active_pos']) ?? 2500000000) : 2500000000;
        $maxCases = max(1, (int) ($body['max_active_cases'] ?? 250));
        $weight = max(0.1, (float) ($body['default_weight'] ?? 1.0));
        $cities = is_array($body['eligible_cities'] ?? null) ? array_values(array_filter(array_map('trim', $body['eligible_cities']))) : [];
        $buckets = is_array($body['eligible_buckets'] ?? null) ? array_values(array_filter(array_map('trim', $body['eligible_buckets']))) : [];
        $clientIds = is_array($body['client_ids'] ?? null) ? array_values(array_filter(array_map('intval', $body['client_ids']))) : [];

        $createdId = Database::transaction(function (PDO $db) use ($orgId, $user, $name, $email, $password, $roleCode, $body, $maxCases, $maxPosPaise, $weight, $cities, $buckets, $clientIds) {
            $nowDb = Time::nowUtcDb();
            $db->prepare('INSERT INTO users (organization_id, name, email, password_hash, role_code, mobile_number, city, is_active, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?)')
                ->execute([
                    $orgId,
                    $name,
                    $email,
                    Security::hashPassword($password),
                    $roleCode,
                    !empty($body['mobile_number']) ? trim((string) $body['mobile_number']) : null,
                    !empty($body['city']) ? trim((string) $body['city']) : null,
                    $nowDb,
                    $nowDb,
                ]);
            $uid = (int) $db->lastInsertId();

            $db->prepare(
                'INSERT INTO executive_capacity_settings (organization_id, user_id, max_active_cases, max_active_pos, default_weight, eligible_cities_json, eligible_buckets_json, updated_at)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
            )->execute([$orgId, $uid, $maxCases, Money::paiseToDecimalString($maxPosPaise), sprintf('%.2f', $weight), json_encode($cities), json_encode($buckets), $nowDb]);

            $insPerm = $db->prepare('INSERT IGNORE INTO user_client_permissions (organization_id, user_id, client_id, can_view, can_manage, created_at) VALUES (?, ?, ?, 1, ?, ?)');
            $chkCli = $db->prepare('SELECT id FROM clients WHERE id = ? AND organization_id = ?');
            foreach ($clientIds as $cid) {
                $chkCli->execute([$cid, $orgId]);
                if ($chkCli->fetch()) {
                    $insPerm->execute([$orgId, $uid, $cid, $roleCode === 'MANAGEMENT' ? 1 : 0, $nowDb]);
                }
            }

            Audit::record($db, $orgId, null, $user['id'], $user['role_code'], 'USER_CREATED', 'user', $uid, null, ['name' => $name, 'email' => $email, 'role_code' => $roleCode]);
            return $uid;
        });

        Response::json(['id' => $createdId], 201);
    }

    public static function updateUser(PDO $pdo, array $user, int $targetId): never
    {
        Security::requireManagement($user);
        $orgId = (int) $user['organization_id'];
        $stmt = $pdo->prepare('SELECT * FROM users WHERE id = ? AND organization_id = ?');
        $stmt->execute([$targetId, $orgId]);
        $existing = $stmt->fetch();
        if (!$existing) {
            Response::error('User not found.', 404);
        }

        $body = Response::jsonBody();
        if ($targetId === (int) $user['id'] && isset($body['is_active']) && $body['is_active'] === false) {
            Response::error('You cannot deactivate your own active management account.', 400);
        }

        $cleanName = array_key_exists('name', $body) ? trim((string) $body['name']) : (string) $existing['name'];
        $cleanRole = in_array($body['role_code'] ?? '', ['MANAGEMENT', 'EMPLOYEE'], true) ? (string) $body['role_code'] : (string) $existing['role_code'];
        $activeFlag = array_key_exists('is_active', $body) ? (!empty($body['is_active']) ? 1 : 0) : (int) $existing['is_active'];
        $cleanMobile = array_key_exists('mobile_number', $body) ? (trim((string) ($body['mobile_number'] ?? '')) ?: null) : $existing['mobile_number'];
        $cleanCity = array_key_exists('city', $body) ? (trim((string) ($body['city'] ?? '')) ?: null) : $existing['city'];
        $password = isset($body['password']) && $body['password'] !== '' ? (string) $body['password'] : null;

        if ($password !== null && strlen($password) < 8) {
            Response::error('Replacement password must be at least 8 characters.', 400);
        }

        Database::transaction(function (PDO $db) use ($orgId, $user, $targetId, $existing, $body, $cleanName, $cleanRole, $activeFlag, $cleanMobile, $cleanCity, $password) {
            $nowDb = Time::nowUtcDb();
            if ($password !== null) {
                $db->prepare('UPDATE users SET name = ?, role_code = ?, mobile_number = ?, city = ?, is_active = ?, password_hash = ?, updated_at = ? WHERE id = ?')
                    ->execute([$cleanName, $cleanRole, $cleanMobile, $cleanCity, $activeFlag, Security::hashPassword($password), $nowDb, $targetId]);
            } else {
                $db->prepare('UPDATE users SET name = ?, role_code = ?, mobile_number = ?, city = ?, is_active = ?, updated_at = ? WHERE id = ?')
                    ->execute([$cleanName, $cleanRole, $cleanMobile, $cleanCity, $activeFlag, $nowDb, $targetId]);
            }

            if ($password !== null || $cleanRole !== $existing['role_code'] || $activeFlag !== (int) $existing['is_active']) {
                Security::revokeAllUserSessions($db, $targetId);
            }

            if (isset($body['max_active_cases']) || isset($body['max_active_pos']) || isset($body['default_weight']) || isset($body['eligible_cities']) || isset($body['eligible_buckets'])) {
                $capStmt = $db->prepare('SELECT * FROM executive_capacity_settings WHERE user_id = ?');
                $capStmt->execute([$targetId]);
                $cap = $capStmt->fetch() ?: [];

                $nextMaxCases = isset($body['max_active_cases']) ? max(1, (int) $body['max_active_cases']) : (int) ($cap['max_active_cases'] ?? 250);
                $nextMaxPosPaise = isset($body['max_active_pos'])
                    ? (Money::parseToPaise($body['max_active_pos']) ?? Money::decimalToPaise($cap['max_active_pos'] ?? '25000000.00'))
                    : Money::decimalToPaise($cap['max_active_pos'] ?? '25000000.00');
                $nextWeight = isset($body['default_weight']) ? max(0.1, (float) $body['default_weight']) : (float) ($cap['default_weight'] ?? 1.0);
                $nextCities = isset($body['eligible_cities']) ? json_encode($body['eligible_cities']) : ($cap['eligible_cities_json'] ?? '[]');
                $nextBuckets = isset($body['eligible_buckets']) ? json_encode($body['eligible_buckets']) : ($cap['eligible_buckets_json'] ?? '[]');

                $db->prepare(
                    'INSERT INTO executive_capacity_settings (organization_id, user_id, max_active_cases, max_active_pos, default_weight, eligible_cities_json, eligible_buckets_json, updated_at)
                     VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                     ON DUPLICATE KEY UPDATE
                       max_active_cases = VALUES(max_active_cases),
                       max_active_pos = VALUES(max_active_pos),
                       default_weight = VALUES(default_weight),
                       eligible_cities_json = VALUES(eligible_cities_json),
                       eligible_buckets_json = VALUES(eligible_buckets_json),
                       updated_at = VALUES(updated_at)'
                )->execute([$orgId, $targetId, $nextMaxCases, Money::paiseToDecimalString($nextMaxPosPaise), sprintf('%.2f', $nextWeight), $nextCities, $nextBuckets, $nowDb]);
            }

            if (is_array($body['client_ids'] ?? null)) {
                $db->prepare('DELETE FROM user_client_permissions WHERE user_id = ?')->execute([$targetId]);
                $ins = $db->prepare('INSERT IGNORE INTO user_client_permissions (organization_id, user_id, client_id, can_view, can_manage, created_at) VALUES (?, ?, ?, 1, ?, ?)');
                $chk = $db->prepare('SELECT id FROM clients WHERE id = ? AND organization_id = ?');
                foreach (array_filter(array_map('intval', $body['client_ids'])) as $cid) {
                    $chk->execute([$cid, $orgId]);
                    if ($chk->fetch()) {
                        $ins->execute([$orgId, $targetId, $cid, $cleanRole === 'MANAGEMENT' ? 1 : 0, $nowDb]);
                    }
                }
            }

            Audit::record($db, $orgId, null, $user['id'], $user['role_code'], 'USER_UPDATED', 'user', $targetId, ['name' => $existing['name'], 'role_code' => $existing['role_code'], 'is_active' => $existing['is_active']], ['name' => $cleanName, 'role_code' => $cleanRole, 'is_active' => $activeFlag]);
        });

        Response::json(['ok' => true]);
    }

    public static function getSettings(PDO $pdo, array $user): never
    {
        $stmt = $pdo->prepare('SELECT setting_key, setting_value_json FROM system_settings WHERE organization_id = ?');
        $stmt->execute([$user['organization_id']]);
        $settings = [];
        foreach ($stmt->fetchAll() as $r) {
            $settings[(string) $r['setting_key']] = json_decode((string) $r['setting_value_json'], true);
        }
        Response::json(['settings' => $settings]);
    }

    public static function updateSetting(PDO $pdo, array $user): never
    {
        Security::requireManagement($user);
        $body = Response::jsonBody();
        $key = trim((string) ($body['key'] ?? ''));
        if ($key === '') {
            Response::error('Setting key is required.', 400);
        }
        $orgId = (int) $user['organization_id'];
        $pdo->prepare(
            'INSERT INTO system_settings (organization_id, setting_key, setting_value_json, updated_by, updated_at)
             VALUES (?, ?, ?, ?, ?)
             ON DUPLICATE KEY UPDATE setting_value_json = VALUES(setting_value_json), updated_by = VALUES(updated_by), updated_at = VALUES(updated_at)'
        )->execute([$orgId, $key, json_encode($body['value'] ?? null), $user['id'], Time::nowUtcDb()]);
        Audit::record($pdo, $orgId, null, $user['id'], $user['role_code'], 'SETTING_UPDATED', 'system_setting', $key, null, $body['value'] ?? null);
        Response::json(['ok' => true]);
    }

    public static function getAuditLogs(PDO $pdo, array $user): never
    {
        Security::requireManagement($user);
        $orgId = (int) $user['organization_id'];
        $page = max(1, (int) ($_GET['page'] ?? 1));
        $pageSize = min(100, max(10, (int) ($_GET['pageSize'] ?? 25)));
        $search = trim((string) ($_GET['search'] ?? ''));
        $action = trim((string) ($_GET['action'] ?? ''));

        $where = ['a.organization_id = ?'];
        $params = [$orgId];
        if ($search !== '') {
            $where[] = '(a.action LIKE ? OR a.entity_type LIKE ? OR a.entity_id LIKE ? OR u.name LIKE ?)';
            $q = "%{$search}%";
            array_push($params, $q, $q, $q, $q);
        }
        if ($action !== '') {
            $where[] = 'a.action = ?';
            $params[] = $action;
        }
        $whereSql = implode(' AND ', $where);
        $cStmt = $pdo->prepare("SELECT COUNT(*) FROM audit_logs a LEFT JOIN users u ON u.id = a.user_id WHERE {$whereSql}");
        $cStmt->execute($params);
        $total = (int) $cStmt->fetchColumn();

        $offset = ($page - 1) * $pageSize;
        $rStmt = $pdo->prepare(
            "SELECT a.*, u.name AS user_name, u.email AS user_email, cl.name AS client_name
             FROM audit_logs a
             LEFT JOIN users u ON u.id = a.user_id
             LEFT JOIN clients cl ON cl.id = a.client_id
             WHERE {$whereSql}
             ORDER BY a.id DESC
             LIMIT ? OFFSET ?"
        );
        $rStmt->execute(array_merge($params, [$pageSize, $offset]));
        $rows = $rStmt->fetchAll();
        foreach ($rows as &$r) {
            $r['created_at'] = Time::dbToIso((string) $r['created_at']);
        }
        Response::json(['rows' => $rows, 'total' => $total, 'page' => $page, 'pageSize' => $pageSize]);
    }

    public static function getCurrentOrganization(PDO $pdo, array $user): never
    {
        $stmt = $pdo->prepare('SELECT id, name, code, is_demo, created_at, updated_at FROM organizations WHERE id = ?');
        $stmt->execute([$user['organization_id']]);
        $org = $stmt->fetch();
        if (!$org) {
            Response::error('Organization not found.', 404);
        }
        Response::json(['organization' => $org]);
    }

    public static function updateCurrentOrganization(PDO $pdo, array $user): never
    {
        Security::requireManagement($user);
        $body = Response::jsonBody();
        $name = trim((string) ($body['name'] ?? ''));
        if ($name === '') {
            Response::error('Organization name cannot be blank.', 400);
        }
        $pdo->prepare('UPDATE organizations SET name = ?, updated_at = ? WHERE id = ?')->execute([$name, Time::nowUtcDb(), $user['organization_id']]);
        Audit::record($pdo, $user['organization_id'], null, $user['id'], $user['role_code'], 'ORGANIZATION_UPDATED', 'organization', $user['organization_id'], null, ['name' => $name]);
        self::getCurrentOrganization($pdo, $user);
    }

    public static function getClientSettings(PDO $pdo, array $user, int $clientId): never
    {
        Security::requireManagement($user);
        $stmt = $pdo->prepare('SELECT id, name, code FROM clients WHERE id = ? AND organization_id = ?');
        $stmt->execute([$clientId, $user['organization_id']]);
        $client = $stmt->fetch();
        if (!$client) {
            Response::error('Client not found.', 404);
        }
        $sStmt = $pdo->prepare('SELECT setting_key, setting_value_json FROM client_settings WHERE client_id = ? AND organization_id = ?');
        $sStmt->execute([$clientId, $user['organization_id']]);
        $settings = [];
        foreach ($sStmt->fetchAll() as $r) {
            $settings[(string) $r['setting_key']] = json_decode((string) $r['setting_value_json'], true);
        }
        Response::json(['client' => $client, 'settings' => $settings]);
    }

    public static function updateClientSetting(PDO $pdo, array $user, int $clientId): never
    {
        Security::requireManagement($user);
        $stmt = $pdo->prepare('SELECT id FROM clients WHERE id = ? AND organization_id = ?');
        $stmt->execute([$clientId, $user['organization_id']]);
        if (!$stmt->fetch()) {
            Response::error('Client not found.', 404);
        }
        $body = Response::jsonBody();
        $key = trim((string) ($body['key'] ?? ''));
        if ($key === '') {
            Response::error('Client setting key is required.', 400);
        }
        $pdo->prepare(
            'INSERT INTO client_settings (organization_id, client_id, setting_key, setting_value_json, updated_at)
             VALUES (?, ?, ?, ?, ?)
             ON DUPLICATE KEY UPDATE setting_value_json = VALUES(setting_value_json), updated_at = VALUES(updated_at)'
        )->execute([$user['organization_id'], $clientId, $key, json_encode($body['value'] ?? null), Time::nowUtcDb()]);
        Audit::record($pdo, $user['organization_id'], $clientId, $user['id'], $user['role_code'], 'CLIENT_SETTING_UPDATED', 'client_setting', "{$clientId}:{$key}", null, $body['value'] ?? null);
        Response::json(['ok' => true]);
    }

    public static function exportOrgBackup(PDO $pdo, array $user): never
    {
        Security::requireManagement($user);
        if (!Security::checkRateLimit('org_backup_export', (string) $user['id'], 5, 60)) {
            Response::error('Too many backup export requests. Please wait one minute.', 429);
        }
        $body = Response::jsonBody();
        $currentPassword = (string) ($body['currentPassword'] ?? '');
        if ($currentPassword === '') {
            Response::error('Current password confirmation is required to export organization backup.', 400);
        }
        $stmt = $pdo->prepare('SELECT password_hash FROM users WHERE id = ? AND organization_id = ?');
        $stmt->execute([$user['id'], $user['organization_id']]);
        $row = $stmt->fetch();
        if (!$row || !Security::verifyPassword($currentPassword, (string) $row['password_hash'])) {
            Response::error('Invalid password confirmation.', 401);
        }

        $orgId = (int) $user['organization_id'];
        $fetchAll = static function (string $sql) use ($pdo, $orgId): array {
            $s = $pdo->prepare($sql);
            $s->execute([$orgId]);
            return $s->fetchAll();
        };

        $payload = [
            'exported_at' => Time::nowUtcIso(),
            'schema_version' => '2026.1',
            'organization' => $fetchAll('SELECT id, name, code, is_demo, created_at, updated_at FROM organizations WHERE id = ?')[0] ?? null,
            'clients' => $fetchAll('SELECT * FROM clients WHERE organization_id = ?'),
            'users' => $fetchAll('SELECT id, organization_id, name, email, role_code, mobile_number, city, is_active, created_at, updated_at FROM users WHERE organization_id = ?'),
            'cases' => $fetchAll('SELECT * FROM cases WHERE organization_id = ?'),
            'case_ownership_history' => $fetchAll('SELECT * FROM case_ownership_history WHERE organization_id = ?'),
            'case_settlements' => $fetchAll('SELECT * FROM case_settlements WHERE organization_id = ?'),
            'case_settlement_events' => $fetchAll('SELECT * FROM case_settlement_events WHERE organization_id = ?'),
            'payment_transactions' => $fetchAll('SELECT * FROM payment_transactions WHERE organization_id = ?'),
            'rollback_cases' => $fetchAll('SELECT * FROM rollback_cases WHERE organization_id = ?'),
            'audit_logs' => $fetchAll('SELECT * FROM audit_logs WHERE organization_id = ?'),
        ];

        Audit::record($pdo, $orgId, null, $user['id'], $user['role_code'], 'ORG_SANITIZED_BACKUP_EXPORTED', 'organization', $orgId);
        $stamp = substr(Time::nowUtcIso(), 0, 10);
        header('Content-Type: application/json; charset=utf-8');
        header("Content-Disposition: attachment; filename=\"mahavtaar_org_{$orgId}_backup_{$stamp}.json\"");
        echo json_encode($payload, JSON_PRETTY_PRINT | JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
        exit;
    }
}
