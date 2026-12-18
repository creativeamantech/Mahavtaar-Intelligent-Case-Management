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
use RuntimeException;

final class RollbackController
{
    public static function list(PDO $pdo, array $user): never
    {
        $authIds = Security::getAuthorizedClientIds($pdo, $user);
        if (count($authIds) === 0) {
            Response::json(['rollbacks' => []]);
        }

        $clientId = !empty($_GET['clientId']) ? (int) $_GET['clientId'] : null;
        if ($clientId !== null && !Security::userCanAccessClient($pdo, $user, $clientId)) {
            Response::error('Forbidden: unauthorized client scope.', 403);
        }
        $scopeClients = $clientId !== null ? [$clientId] : $authIds;
        $ph = Database::placeholders($scopeClients);
        $orgId = (int) $user['organization_id'];

        $where = ['rc.organization_id = ?', "rc.client_id IN ({$ph})"];
        $params = array_merge([$orgId], $scopeClients);

        if ($user['role_code'] === 'EMPLOYEE') {
            $where[] = 'rc.rollback_owner_id = ?';
            $params[] = (int) $user['id'];
        }

        $stmt = $pdo->prepare(
            "SELECT rc.*, c.agreement_id, c.customer_name, c.city, c.bucket, c.principal_outstanding,
                    c.case_status, c.settlement_status, c.settlement_discrepancy_flag,
                    cl.name AS client_name,
                    orig_u.name AS original_owner_name,
                    rb_u.name AS rollback_owner_name,
                    (SELECT COALESCE(SUM(pt.amount), 0) FROM payment_transactions pt
                     WHERE pt.case_id = c.id AND pt.decision = 'PAID') AS original_paid_dec,
                    (SELECT COALESCE(SUM(pt.amount), 0) FROM payment_transactions pt
                     WHERE pt.case_id = c.id AND pt.decision = 'REVERSED') AS reversed_dec,
                    (SELECT GROUP_CONCAT(DISTINCT pt.payment_type) FROM payment_transactions pt
                     WHERE pt.case_id = c.id AND pt.decision IN ('PAID', 'REVERSED')) AS original_payment_types
             FROM rollback_cases rc
             JOIN cases c ON c.id = rc.case_id
             JOIN clients cl ON cl.id = rc.client_id
             LEFT JOIN users orig_u ON orig_u.id = rc.original_owner_id
             LEFT JOIN users rb_u ON rb_u.id = rc.rollback_owner_id
             WHERE " . implode(' AND ', $where) . '
             ORDER BY rc.id DESC'
        );
        $stmt->execute($params);

        $rollbacks = array_map(static function (array $r): array {
            $r['id'] = (int) $r['id'];
            $r['organization_id'] = (int) $r['organization_id'];
            $r['client_id'] = (int) $r['client_id'];
            $r['case_id'] = (int) $r['case_id'];
            $r['principal_outstanding_paise'] = Money::decimalToPaise($r['principal_outstanding']);
            $r['original_paid_amount_paise'] = Money::decimalToPaise($r['original_paid_dec']);
            $r['reversed_amount_paise'] = Money::decimalToPaise($r['reversed_dec']);
            unset($r['principal_outstanding'], $r['original_paid_dec'], $r['reversed_dec']);
            $r['assigned_at'] = Time::dbToIso($r['assigned_at'] ?? null);
            $r['closed_at'] = Time::dbToIso($r['closed_at'] ?? null);
            $r['created_at'] = Time::dbToIso((string) $r['created_at']);
            return $r;
        }, $stmt->fetchAll());

        Response::json(['rollbacks' => $rollbacks]);
    }

    public static function eligibleCases(PDO $pdo, array $user): never
    {
        Security::requireManagement($user);
        $authIds = Security::getAuthorizedClientIds($pdo, $user);
        if (count($authIds) === 0) {
            Response::json(['cases' => []]);
        }

        $clientId = !empty($_GET['clientId']) ? (int) $_GET['clientId'] : null;
        if ($clientId !== null && !Security::userCanAccessClient($pdo, $user, $clientId)) {
            Response::error('Forbidden: unauthorized client scope.', 403);
        }
        $scopeClients = $clientId !== null ? [$clientId] : $authIds;
        $ph = Database::placeholders($scopeClients);

        $stmt = $pdo->prepare(
            "SELECT c.id, c.agreement_id, c.customer_name, c.city, c.bucket,
                    c.principal_outstanding, cl.name AS client_name,
                    u.name AS original_owner_name
             FROM cases c
             JOIN clients cl ON cl.id = c.client_id
             LEFT JOIN users u ON u.id = c.current_owner_id
             WHERE c.organization_id = ? AND c.client_id IN ({$ph})
               AND (c.case_status = 'Closed Settled' OR c.settlement_status = 'FULLY_SETTLED')
               AND NOT EXISTS (SELECT 1 FROM rollback_cases rc WHERE rc.case_id = c.id AND rc.rollback_status != 'CLOSED')
             ORDER BY c.updated_at DESC
             LIMIT 100"
        );
        $stmt->execute(array_merge([(int) $user['organization_id']], $scopeClients));

        $cases = array_map(static function (array $r): array {
            $r['id'] = (int) $r['id'];
            $r['principal_outstanding_paise'] = Money::decimalToPaise($r['principal_outstanding']);
            unset($r['principal_outstanding']);
            return $r;
        }, $stmt->fetchAll());

        Response::json(['cases' => $cases]);
    }

    public static function assign(PDO $pdo, array $user, ?string $ipAddress, ?string $requestRef): never
    {
        Security::requireManagement($user);
        $body = Response::jsonBody();
        $caseId = (int) ($body['caseId'] ?? 0);
        $rollbackExecutiveId = (int) ($body['rollbackExecutiveId'] ?? 0);
        $remarks = trim((string) ($body['remarks'] ?? ''));

        if ($caseId <= 0 || $rollbackExecutiveId <= 0 || $remarks === '') {
            Response::error('Case, rollback executive, and remarks are required.', 400);
        }

        try {
            $rollbackId = Database::transaction(function (PDO $db) use ($user, $caseId, $rollbackExecutiveId, $remarks, $ipAddress, $requestRef) {
                $orgId = (int) $user['organization_id'];
                $nowDb = Time::nowUtcDb();

                $cStmt = $db->prepare('SELECT * FROM cases WHERE id = ? AND organization_id = ? FOR UPDATE');
                $cStmt->execute([$caseId, $orgId]);
                $c = $cStmt->fetch();
                if (!$c) {
                    throw new RuntimeException('Case not found.');
                }
                if ($c['case_status'] !== 'Closed Settled' && $c['settlement_status'] !== 'FULLY_SETTLED') {
                    throw new RuntimeException('Only confirmed settled (Closed Settled) cases can enter the Rollback exception workflow.');
                }

                $execStmt = $db->prepare("SELECT id, name FROM users WHERE id = ? AND organization_id = ? AND role_code = 'EMPLOYEE' AND is_active = 1");
                $execStmt->execute([$rollbackExecutiveId, $orgId]);
                $exec = $execStmt->fetch();
                if (!$exec) {
                    throw new RuntimeException('Valid active rollback executive not found.');
                }

                $origOwner = $c['current_owner_id'] !== null ? (int) $c['current_owner_id'] : null;
                if ($origOwner === null) {
                    $ohStmt = $db->prepare('SELECT owner_id FROM case_ownership_history WHERE case_id = ? ORDER BY id DESC LIMIT 1');
                    $ohStmt->execute([$caseId]);
                    $oh = $ohStmt->fetch();
                    $origOwner = $oh ? (int) $oh['owner_id'] : null;
                }

                $db->prepare(
                    "INSERT INTO rollback_cases (
                        organization_id, client_id, case_id, original_owner_id, rollback_owner_id,
                        rollback_status, remarks, assigned_at, created_at
                    ) VALUES (?, ?, ?, ?, ?, 'ASSIGNED', ?, ?, ?)"
                )->execute([$orgId, (int) $c['client_id'], $caseId, $origOwner, $rollbackExecutiveId, $remarks, $nowDb, $nowDb]);

                $rbId = (int) $db->lastInsertId();

                $db->prepare('INSERT INTO rollback_assignments (rollback_case_id, executive_id, assigned_by, assigned_at) VALUES (?, ?, ?, ?)')
                    ->execute([$rbId, $rollbackExecutiveId, (int) $user['id'], $nowDb]);

                $db->prepare("INSERT INTO rollback_history (rollback_case_id, action, actor_id, remarks, created_at) VALUES (?, 'ROLLBACK_ASSIGNED', ?, ?, ?)")
                    ->execute([$rbId, (int) $user['id'], $remarks, $nowDb]);

                $db->prepare("UPDATE cases SET case_status = 'Rollback Assigned', is_locked = 1, version = version + 1, updated_at = ? WHERE id = ?")
                    ->execute([$nowDb, $caseId]);

                $db->prepare(
                    "INSERT INTO case_status_history (organization_id, client_id, case_id, old_status, new_status, changed_by, reason, created_at)
                     VALUES (?, ?, ?, ?, 'Rollback Assigned', ?, ?, ?)"
                )->execute([$orgId, (int) $c['client_id'], $caseId, (string) $c['case_status'], (int) $user['id'], "Rollback #{$rbId}: {$remarks}", $nowDb]);

                Audit::record(
                    $db,
                    $orgId,
                    (int) $c['client_id'],
                    (int) $user['id'],
                    (string) $user['role_code'],
                    'ROLLBACK_ASSIGNED',
                    'rollback_case',
                    $rbId,
                    null,
                    ['caseId' => $caseId, 'rollbackExecutiveId' => $rollbackExecutiveId, 'originalOwnerId' => $origOwner, 'remarks' => $remarks],
                    $ipAddress,
                    $requestRef
                );

                return $rbId;
            });

            Response::json(['ok' => true, 'rollbackId' => $rollbackId], 201);
        } catch (RuntimeException $e) {
            Response::error($e->getMessage(), 400);
        }
    }

    public static function close(PDO $pdo, array $user, int $rbId, ?string $ipAddress, ?string $requestRef): never
    {
        Security::requireManagement($user);
        $body = Response::jsonBody();
        $remarks = trim((string) ($body['remarks'] ?? 'Rollback closed by Management'));
        if ($remarks === '') {
            $remarks = 'Rollback closed by Management';
        }

        try {
            Database::transaction(function (PDO $db) use ($user, $rbId, $remarks, $ipAddress, $requestRef) {
                $orgId = (int) $user['organization_id'];
                $nowDb = Time::nowUtcDb();

                $stmt = $db->prepare('SELECT * FROM rollback_cases WHERE id = ? AND organization_id = ? FOR UPDATE');
                $stmt->execute([$rbId, $orgId]);
                $rc = $stmt->fetch();
                if (!$rc) {
                    throw new RuntimeException('Rollback record not found.');
                }
                if ($rc['rollback_status'] === 'CLOSED') {
                    throw new RuntimeException('Rollback case is already closed.');
                }

                $db->prepare("UPDATE rollback_cases SET rollback_status = 'CLOSED', closed_at = ?, remarks = ? WHERE id = ?")
                    ->execute([$nowDb, $remarks, $rbId]);

                $db->prepare("INSERT INTO rollback_history (rollback_case_id, action, actor_id, remarks, created_at) VALUES (?, 'ROLLBACK_CLOSED', ?, ?, ?)")
                    ->execute([$rbId, (int) $user['id'], $remarks, $nowDb]);

                $cs = $db->prepare('SELECT case_status FROM cases WHERE id = ? FOR UPDATE');
                $cs->execute([(int) $rc['case_id']]);
                $caseRow = $cs->fetch();

                $db->prepare("UPDATE cases SET case_status = 'Rollback Closed', version = version + 1, updated_at = ? WHERE id = ?")
                    ->execute([$nowDb, (int) $rc['case_id']]);

                $db->prepare(
                    "INSERT INTO case_status_history (organization_id, client_id, case_id, old_status, new_status, changed_by, reason, created_at)
                     VALUES (?, ?, ?, ?, 'Rollback Closed', ?, ?, ?)"
                )->execute([
                    $orgId,
                    (int) $rc['client_id'],
                    (int) $rc['case_id'],
                    $caseRow ? (string) $caseRow['case_status'] : 'Rollback Assigned',
                    (int) $user['id'],
                    $remarks,
                    $nowDb,
                ]);

                Audit::record(
                    $db,
                    $orgId,
                    (int) $rc['client_id'],
                    (int) $user['id'],
                    (string) $user['role_code'],
                    'ROLLBACK_CLOSED',
                    'rollback_case',
                    $rbId,
                    null,
                    ['remarks' => $remarks],
                    $ipAddress,
                    $requestRef
                );
            });
            Response::json(['ok' => true]);
        } catch (RuntimeException $e) {
            Response::error($e->getMessage(), 400);
        }
    }
}
