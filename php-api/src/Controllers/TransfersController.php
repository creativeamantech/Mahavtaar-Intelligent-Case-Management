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

final class TransfersController
{
    public static function list(PDO $pdo, array $user): never
    {
        $authIds = Security::getAuthorizedClientIds($pdo, $user);
        if (count($authIds) === 0) {
            Response::json(['transfers' => []]);
        }

        $clientId = !empty($_GET['clientId']) ? (int) $_GET['clientId'] : null;
        if ($clientId !== null && !Security::userCanAccessClient($pdo, $user, $clientId)) {
            Response::error('Forbidden: unauthorized client scope.', 403);
        }
        $scopeClients = $clientId !== null ? [$clientId] : $authIds;
        $ph = Database::placeholders($scopeClients);

        $where = ['tr.organization_id = ?', "tr.client_id IN ({$ph})"];
        $params = array_merge([(int) $user['organization_id']], $scopeClients);

        if ($user['role_code'] === 'EMPLOYEE') {
            $where[] = '(tr.requesting_employee_id = ? OR tr.receiving_employee_id = ?)';
            $params[] = (int) $user['id'];
            $params[] = (int) $user['id'];
        }

        $stmt = $pdo->prepare(
            "SELECT tr.*, cl.name AS client_name,
                    req_u.name AS requesting_employee_name,
                    rec_u.name AS receiving_employee_name
             FROM case_transfer_requests tr
             JOIN clients cl ON cl.id = tr.client_id
             JOIN users req_u ON req_u.id = tr.requesting_employee_id
             JOIN users rec_u ON rec_u.id = tr.receiving_employee_id
             WHERE " . implode(' AND ', $where) . '
             ORDER BY tr.id DESC
             LIMIT 100'
        );
        $stmt->execute($params);
        $rows = $stmt->fetchAll();

        $itemsStmt = $pdo->prepare(
            'SELECT c.id, c.agreement_id, c.customer_name, c.city, c.bucket, c.principal_outstanding
             FROM case_transfer_request_items tri
             JOIN cases c ON c.id = tri.case_id
             WHERE tri.transfer_request_id = ?'
        );

        $transfers = [];
        foreach ($rows as $r) {
            $itemsStmt->execute([(int) $r['id']]);
            $cases = [];
            foreach ($itemsStmt->fetchAll() as $c) {
                $c['id'] = (int) $c['id'];
                $c['principal_outstanding_paise'] = Money::decimalToPaise($c['principal_outstanding']);
                unset($c['principal_outstanding']);
                $cases[] = $c;
            }
            $r['id'] = (int) $r['id'];
            $r['organization_id'] = (int) $r['organization_id'];
            $r['client_id'] = (int) $r['client_id'];
            $r['requesting_employee_id'] = (int) $r['requesting_employee_id'];
            $r['receiving_employee_id'] = (int) $r['receiving_employee_id'];
            $r['requested_at'] = Time::dbToIso((string) $r['requested_at']);
            $r['accepted_at'] = Time::dbToIso($r['accepted_at'] ?? null);
            $r['approved_at'] = Time::dbToIso($r['approved_at'] ?? null);
            $r['final_ownership_at'] = Time::dbToIso($r['final_ownership_at'] ?? null);
            $r['cases'] = $cases;
            $transfers[] = $r;
        }

        Response::json(['transfers' => $transfers]);
    }

    public static function create(PDO $pdo, array $user, ?string $ipAddress, ?string $requestRef): never
    {
        $body = Response::jsonBody();
        $caseIds = array_values(array_unique(array_filter(array_map('intval', is_array($body['caseIds'] ?? null) ? $body['caseIds'] : []))));
        $receivingEmployeeId = (int) ($body['receivingEmployeeId'] ?? 0);
        $reason = trim((string) ($body['reason'] ?? ''));

        if (count($caseIds) === 0 || $receivingEmployeeId <= 0 || $reason === '') {
            Response::error('Select at least one active case, receiving executive, and transfer reason.', 400);
        }
        if ($receivingEmployeeId === (int) $user['id']) {
            Response::error('Cannot request transfer to yourself.', 400);
        }

        try {
            $result = Database::transaction(function (PDO $db) use ($user, $caseIds, $receivingEmployeeId, $reason, $ipAddress, $requestRef) {
                $nowDb = Time::nowUtcDb();
                $orgId = (int) $user['organization_id'];

                $recStmt = $db->prepare('SELECT id, name, role_code, is_active FROM users WHERE id = ? AND organization_id = ?');
                $recStmt->execute([$receivingEmployeeId, $orgId]);
                $receiver = $recStmt->fetch();
                if (!$receiver || !(int) $receiver['is_active'] || $receiver['role_code'] !== 'EMPLOYEE') {
                    throw new RuntimeException('Receiving executive is inactive or invalid.');
                }

                $firstStmt = $db->prepare('SELECT client_id FROM cases WHERE id = ? AND organization_id = ?');
                $firstStmt->execute([$caseIds[0], $orgId]);
                $firstCase = $firstStmt->fetch();
                if (!$firstCase) {
                    throw new RuntimeException('Case not found.');
                }
                $clientId = (int) $firstCase['client_id'];

                if (!Security::userCanAccessClient($db, $user, $clientId)) {
                    throw new RuntimeException('Unauthorized client access.');
                }

                $permStmt = $db->prepare('SELECT can_view FROM user_client_permissions WHERE user_id = ? AND client_id = ?');
                $permStmt->execute([$receivingEmployeeId, $clientId]);
                $recPerm = $permStmt->fetch();
                if (!$recPerm || !(int) $recPerm['can_view']) {
                    throw new RuntimeException("{$receiver['name']} is not authorized for this client.");
                }

                $caseCheckStmt = $db->prepare('SELECT * FROM cases WHERE id = ? AND organization_id = ? FOR UPDATE');
                foreach ($caseIds as $cid) {
                    $caseCheckStmt->execute([$cid, $orgId]);
                    $c = $caseCheckStmt->fetch();
                    if (!$c) {
                        throw new RuntimeException("Case #{$cid} not found.");
                    }
                    if ((int) $c['client_id'] !== $clientId) {
                        throw new RuntimeException('All cases in a transfer batch must belong to the same client.');
                    }
                    if ($user['role_code'] === 'EMPLOYEE' && (int) $c['current_owner_id'] !== (int) $user['id']) {
                        throw new RuntimeException("You do not currently own {$c['agreement_id']}.");
                    }
                    if ($c['case_status'] !== 'Active') {
                        throw new RuntimeException("Case {$c['agreement_id']} is \"{$c['case_status']}\" and cannot be transferred.");
                    }
                }

                $batchRef = 'TRF-' . strtoupper(bin2hex(random_bytes(4)));
                $db->prepare(
                    "INSERT INTO case_transfer_requests (
                        organization_id, client_id, batch_ref, requesting_employee_id, receiving_employee_id,
                        status, reason, requested_at
                    ) VALUES (?, ?, ?, ?, ?, 'PENDING_ACCEPTANCE', ?, ?)"
                )->execute([$orgId, $clientId, $batchRef, (int) $user['id'], $receivingEmployeeId, $reason, $nowDb]);

                $transferId = (int) $db->lastInsertId();
                $itemStmt = $db->prepare('INSERT INTO case_transfer_request_items (transfer_request_id, case_id) VALUES (?, ?)');
                foreach ($caseIds as $cid) {
                    $itemStmt->execute([$transferId, $cid]);
                }

                Audit::record(
                    $db,
                    $orgId,
                    $clientId,
                    (int) $user['id'],
                    (string) $user['role_code'],
                    'TRANSFER_REQUESTED',
                    'case_transfer_request',
                    $transferId,
                    null,
                    ['batchRef' => $batchRef, 'receivingEmployeeId' => $receivingEmployeeId, 'caseCount' => count($caseIds), 'reason' => $reason],
                    $ipAddress,
                    $requestRef
                );

                return ['transferId' => $transferId, 'batchRef' => $batchRef];
            });

            Response::json(array_merge(['ok' => true], $result), 201);
        } catch (RuntimeException $e) {
            Response::error($e->getMessage(), 400);
        }
    }

    public static function respond(PDO $pdo, array $user, int $transferId, ?string $ipAddress, ?string $requestRef): never
    {
        $body = Response::jsonBody();
        $decision = strtoupper(trim((string) ($body['decision'] ?? '')));
        if ($decision !== 'ACCEPT' && $decision !== 'REJECT') {
            Response::error('Decision must be ACCEPT or REJECT.', 400);
        }

        try {
            Database::transaction(function (PDO $db) use ($user, $transferId, $decision, $ipAddress, $requestRef) {
                $nowDb = Time::nowUtcDb();
                $orgId = (int) $user['organization_id'];
                $stmt = $db->prepare('SELECT * FROM case_transfer_requests WHERE id = ? AND organization_id = ? FOR UPDATE');
                $stmt->execute([$transferId, $orgId]);
                $tr = $stmt->fetch();
                if (!$tr) {
                    throw new RuntimeException('Transfer request not found.');
                }
                if ((int) $tr['receiving_employee_id'] !== (int) $user['id'] && $user['role_code'] !== 'MANAGEMENT') {
                    throw new RuntimeException('Only the receiving executive can respond to this transfer request.');
                }
                if ($tr['status'] !== 'PENDING_ACCEPTANCE') {
                    throw new RuntimeException("Transfer request is already \"{$tr['status']}\".");
                }

                $nextStatus = $decision === 'ACCEPT' ? 'ACCEPTED' : 'REJECTED';
                $db->prepare('UPDATE case_transfer_requests SET status = ?, accepted_at = ? WHERE id = ?')
                    ->execute([$nextStatus, $nowDb, $transferId]);

                Audit::record(
                    $db,
                    $orgId,
                    (int) $tr['client_id'],
                    (int) $user['id'],
                    (string) $user['role_code'],
                    "TRANSFER_RECIPIENT_{$decision}",
                    'case_transfer_request',
                    $transferId,
                    null,
                    ['status' => $nextStatus],
                    $ipAddress,
                    $requestRef
                );
            });
            Response::json(['ok' => true]);
        } catch (RuntimeException $e) {
            Response::error($e->getMessage(), 400);
        }
    }

    public static function cancel(PDO $pdo, array $user, int $transferId, ?string $ipAddress, ?string $requestRef): never
    {
        try {
            Database::transaction(function (PDO $db) use ($user, $transferId, $ipAddress, $requestRef) {
                $orgId = (int) $user['organization_id'];
                $stmt = $db->prepare('SELECT * FROM case_transfer_requests WHERE id = ? AND organization_id = ? FOR UPDATE');
                $stmt->execute([$transferId, $orgId]);
                $tr = $stmt->fetch();
                if (!$tr) {
                    throw new RuntimeException('Transfer request not found.');
                }
                if ($user['role_code'] !== 'MANAGEMENT' && (int) $tr['requesting_employee_id'] !== (int) $user['id']) {
                    throw new RuntimeException('Only the requesting executive or Management can cancel this transfer request.');
                }
                if (!in_array((string) $tr['status'], ['PENDING_ACCEPTANCE', 'ACCEPTED'], true)) {
                    throw new RuntimeException("Transfer request is \"{$tr['status']}\" and cannot be cancelled.");
                }

                $db->prepare("UPDATE case_transfer_requests SET status = 'CANCELLED' WHERE id = ?")
                    ->execute([$transferId]);

                Audit::record(
                    $db,
                    $orgId,
                    (int) $tr['client_id'],
                    (int) $user['id'],
                    (string) $user['role_code'],
                    'TRANSFER_CANCELLED',
                    'case_transfer_request',
                    $transferId,
                    null,
                    ['previousStatus' => $tr['status']],
                    $ipAddress,
                    $requestRef
                );
            });
            Response::json(['ok' => true]);
        } catch (RuntimeException $e) {
            Response::error($e->getMessage(), 400);
        }
    }

    private static function verifyCapacity(PDO $db, int $orgId, int $targetUserId, int $addedCount, int $addedPosPaise, bool $overrideCapacity): void
    {
        if ($overrideCapacity) {
            return;
        }
        $capStmt = $db->prepare('SELECT max_active_cases, max_active_pos FROM executive_capacity_settings WHERE user_id = ?');
        $capStmt->execute([$targetUserId]);
        $cap = $capStmt->fetch();

        $maxCases = $cap ? (int) $cap['max_active_cases'] : 250;
        $maxPosPaise = $cap ? Money::decimalToPaise($cap['max_active_pos']) : 2500000000;

        $curStmt = $db->prepare(
            "SELECT COUNT(*) AS cnt, COALESCE(SUM(principal_outstanding), 0) AS pos
             FROM cases
             WHERE organization_id = ? AND current_owner_id = ? AND case_status IN ('Active', 'Release Requested')"
        );
        $curStmt->execute([$orgId, $targetUserId]);
        $cur = $curStmt->fetch();
        $curCount = (int) ($cur['cnt'] ?? 0);
        $curPosPaise = Money::decimalToPaise($cur['pos'] ?? '0');

        if ($curCount + $addedCount > $maxCases) {
            throw new RuntimeException(
                "Target executive case capacity exceeded ({$curCount} + {$addedCount} > {$maxCases}). Enable capacity override if authorized."
            );
        }
        if ($curPosPaise + $addedPosPaise > $maxPosPaise) {
            throw new RuntimeException(
                'Target executive POS capacity exceeded. Enable capacity override if authorized.'
            );
        }
    }

    public static function approve(PDO $pdo, array $user, int $transferId, ?string $ipAddress, ?string $requestRef): never
    {
        Security::requireManagement($user);
        $body = Response::jsonBody();
        $decision = strtoupper(trim((string) ($body['decision'] ?? 'APPROVE')));
        $overrideCapacity = (bool) ($body['overrideCapacity'] ?? false);

        try {
            Database::transaction(function (PDO $db) use ($user, $transferId, $decision, $overrideCapacity, $ipAddress, $requestRef) {
                $nowDb = Time::nowUtcDb();
                $orgId = (int) $user['organization_id'];

                $stmt = $db->prepare('SELECT * FROM case_transfer_requests WHERE id = ? AND organization_id = ? FOR UPDATE');
                $stmt->execute([$transferId, $orgId]);
                $tr = $stmt->fetch();
                if (!$tr) {
                    throw new RuntimeException('Transfer request not found.');
                }

                if ($decision === 'REJECT') {
                    if ($tr['status'] === 'COMPLETED') {
                        throw new RuntimeException('Completed transfer cannot be rejected.');
                    }
                    $db->prepare("UPDATE case_transfer_requests SET status = 'REJECTED' WHERE id = ?")->execute([$transferId]);
                    Audit::record(
                        $db,
                        $orgId,
                        (int) $tr['client_id'],
                        (int) $user['id'],
                        (string) $user['role_code'],
                        'TRANSFER_MANAGEMENT_REJECTED',
                        'case_transfer_request',
                        $transferId,
                        null,
                        null,
                        $ipAddress,
                        $requestRef
                    );
                    return;
                }

                if ($tr['status'] !== 'ACCEPTED') {
                    throw new RuntimeException('Recipient acceptance is required before management approves employee transfer.');
                }

                $itemsStmt = $db->prepare('SELECT case_id FROM case_transfer_request_items WHERE transfer_request_id = ?');
                $itemsStmt->execute([$transferId]);
                $items = $itemsStmt->fetchAll();

                $newOwnerId = (int) $tr['receiving_employee_id'];
                $clientId = (int) $tr['client_id'];
                $addedPosPaise = 0;
                $caseRecords = [];

                $caseLockStmt = $db->prepare('SELECT * FROM cases WHERE id = ? AND organization_id = ? FOR UPDATE');
                foreach ($items as $item) {
                    $caseLockStmt->execute([(int) $item['case_id'], $orgId]);
                    $c = $caseLockStmt->fetch();
                    if (!$c || $c['case_status'] !== 'Active') {
                        throw new RuntimeException("Case #{$item['case_id']} is no longer Active; atomic transfer aborted.");
                    }
                    $addedPosPaise += Money::decimalToPaise($c['principal_outstanding']);
                    $caseRecords[] = $c;
                }

                self::verifyCapacity($db, $orgId, $newOwnerId, count($caseRecords), $addedPosPaise, $overrideCapacity);

                $closeHistStmt = $db->prepare(
                    'UPDATE case_ownership_history SET released_at = ?, release_reference = ?
                     WHERE case_id = ? AND released_at IS NULL'
                );
                $insertHistStmt = $db->prepare(
                    "INSERT INTO case_ownership_history (
                        organization_id, client_id, case_id, owner_id, assigned_at, released_at,
                        assignment_type, assigned_by, transfer_reference, created_at
                    ) VALUES (?, ?, ?, ?, ?, NULL, 'EMPLOYEE_TRANSFER', ?, ?, ?)"
                );
                $updateCaseStmt = $db->prepare(
                    'UPDATE cases SET current_owner_id = ?, version = version + 1, updated_at = ? WHERE id = ?'
                );

                foreach ($caseRecords as $c) {
                    $cid = (int) $c['id'];
                    $closeHistStmt->execute([$nowDb, (string) $tr['batch_ref'], $cid]);
                    $insertHistStmt->execute([
                        $orgId,
                        $clientId,
                        $cid,
                        $newOwnerId,
                        $nowDb,
                        (int) $user['id'],
                        (string) $tr['batch_ref'],
                        $nowDb,
                    ]);
                    $updateCaseStmt->execute([$newOwnerId, $nowDb, $cid]);
                }

                $db->prepare(
                    "UPDATE case_transfer_requests
                     SET status = 'COMPLETED', approved_at = ?, final_ownership_at = ?
                     WHERE id = ?"
                )->execute([$nowDb, $nowDb, $transferId]);

                Audit::record(
                    $db,
                    $orgId,
                    $clientId,
                    (int) $user['id'],
                    (string) $user['role_code'],
                    'TRANSFER_COMPLETED',
                    'case_transfer_request',
                    $transferId,
                    null,
                    ['newOwnerId' => $newOwnerId, 'caseCount' => count($items), 'overrideCapacity' => $overrideCapacity],
                    $ipAddress,
                    $requestRef
                );
            });

            Response::json(['ok' => true]);
        } catch (RuntimeException $e) {
            Response::error($e->getMessage(), 409);
        }
    }

    public static function directReassign(PDO $pdo, array $user, ?string $ipAddress, ?string $requestRef): never
    {
        Security::requireManagement($user);
        $body = Response::jsonBody();
        $caseIds = array_values(array_unique(array_filter(array_map('intval', is_array($body['caseIds'] ?? null) ? $body['caseIds'] : []))));
        $receivingEmployeeId = (int) ($body['receivingEmployeeId'] ?? 0);
        $reason = trim((string) ($body['reason'] ?? 'Management Direct Reassignment'));
        if ($reason === '') {
            $reason = 'Management Direct Reassignment';
        }
        $overrideCapacity = (bool) ($body['overrideCapacity'] ?? false);

        if (count($caseIds) === 0 || $receivingEmployeeId <= 0) {
            Response::error('Select cases and target executive.', 400);
        }

        try {
            Database::transaction(function (PDO $db) use ($user, $caseIds, $receivingEmployeeId, $reason, $overrideCapacity, $ipAddress, $requestRef) {
                $orgId = (int) $user['organization_id'];
                $nowDb = Time::nowUtcDb();

                $targetStmt = $db->prepare('SELECT id, name, role_code, is_active FROM users WHERE id = ? AND organization_id = ?');
                $targetStmt->execute([$receivingEmployeeId, $orgId]);
                $target = $targetStmt->fetch();
                if (!$target || !(int) $target['is_active'] || $target['role_code'] !== 'EMPLOYEE') {
                    throw new RuntimeException('Target executive is invalid or inactive.');
                }

                $addedCount = 0;
                $addedPosPaise = 0;
                $caseList = [];

                $caseLockStmt = $db->prepare('SELECT * FROM cases WHERE id = ? AND organization_id = ? FOR UPDATE');
                $permStmt = $db->prepare('SELECT can_view FROM user_client_permissions WHERE user_id = ? AND client_id = ?');

                foreach ($caseIds as $cid) {
                    $caseLockStmt->execute([$cid, $orgId]);
                    $c = $caseLockStmt->fetch();
                    if (!$c) {
                        throw new RuntimeException("Case #{$cid} not found.");
                    }
                    if (
                        $c['settlement_status'] === 'FULLY_SETTLED' ||
                        $c['case_status'] === 'Closed Settled' ||
                        $c['case_status'] === 'Rollback Assigned' ||
                        $c['case_status'] === 'Rollback Closed' ||
                        (int) $c['is_locked'] === 1 ||
                        $c['case_status'] === 'Release Requested'
                    ) {
                        throw new RuntimeException("Case {$c['agreement_id']} is \"{$c['case_status']}\" and locked against reassignment.");
                    }

                    $clientId = (int) $c['client_id'];
                    $permStmt->execute([$receivingEmployeeId, $clientId]);
                    $perm = $permStmt->fetch();
                    if (!$perm || !(int) $perm['can_view']) {
                        throw new RuntimeException("{$target['name']} is not authorized for client of {$c['agreement_id']}.");
                    }

                    if ((int) ($c['current_owner_id'] ?? 0) !== $receivingEmployeeId) {
                        $addedCount++;
                        $addedPosPaise += Money::decimalToPaise($c['principal_outstanding']);
                    }
                    $caseList[] = $c;
                }

                self::verifyCapacity($db, $orgId, $receivingEmployeeId, $addedCount, $addedPosPaise, $overrideCapacity);

                $ref = 'MGT-' . strtoupper(bin2hex(random_bytes(4)));
                $closeHistStmt = $db->prepare(
                    'UPDATE case_ownership_history SET released_at = ?, release_reference = ? WHERE case_id = ? AND released_at IS NULL'
                );
                $insertHistStmt = $db->prepare(
                    "INSERT INTO case_ownership_history (
                        organization_id, client_id, case_id, owner_id, assigned_at, released_at,
                        assignment_type, assigned_by, transfer_reference, created_at
                    ) VALUES (?, ?, ?, ?, ?, NULL, 'MANAGEMENT_DIRECT_REASSIGN', ?, ?, ?)"
                );
                $updateCaseStmt = $db->prepare(
                    "UPDATE cases SET current_owner_id = ?, case_status = 'Active', version = version + 1, updated_at = ? WHERE id = ?"
                );
                $insertStatusHistStmt = $db->prepare(
                    "INSERT INTO case_status_history (organization_id, client_id, case_id, old_status, new_status, changed_by, reason, created_at)
                     VALUES (?, ?, ?, ?, 'Active', ?, ?, ?)"
                );

                foreach ($caseList as $c) {
                    $cid = (int) $c['id'];
                    $clientId = (int) $c['client_id'];
                    if ($c['current_owner_id'] !== null) {
                        $closeHistStmt->execute([$nowDb, $ref, $cid]);
                    }
                    $insertHistStmt->execute([$orgId, $clientId, $cid, $receivingEmployeeId, $nowDb, (int) $user['id'], $ref, $nowDb]);
                    $updateCaseStmt->execute([$receivingEmployeeId, $nowDb, $cid]);
                    if ($c['case_status'] !== 'Active') {
                        $insertStatusHistStmt->execute([$orgId, $clientId, $cid, (string) $c['case_status'], (int) $user['id'], $reason, $nowDb]);
                    }
                }

                Audit::record(
                    $db,
                    $orgId,
                    isset($caseList[0]) ? (int) $caseList[0]['client_id'] : null,
                    (int) $user['id'],
                    (string) $user['role_code'],
                    'MANAGEMENT_DIRECT_REASSIGN',
                    'case',
                    null,
                    null,
                    ['receivingEmployeeId' => $receivingEmployeeId, 'caseIds' => $caseIds, 'reason' => $reason, 'overrideCapacity' => $overrideCapacity],
                    $ipAddress,
                    $requestRef
                );
            });

            Response::json(['ok' => true]);
        } catch (RuntimeException $e) {
            Response::error($e->getMessage(), 409);
        }
    }
}
