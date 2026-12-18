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

final class ReleasesController
{
    private const DEFAULT_REASONS = [
        'Customer not contactable', 'Wrong contact details', 'Customer shifted',
        'Customer dispute', 'Dealer issue', 'Fraud concern', 'Customer unavailable',
        'Repeated unsuccessful attempts', 'Other',
    ];

    public static function getReasons(PDO $pdo, array $user): never
    {
        $stmt = $pdo->prepare("SELECT setting_value_json FROM system_settings WHERE organization_id = ? AND setting_key = 'release_reasons'");
        $stmt->execute([$user['organization_id']]);
        $val = $stmt->fetchColumn();
        $reasons = $val ? json_decode((string) $val, true) : null;
        Response::json(['reasons' => is_array($reasons) && count($reasons) > 0 ? $reasons : self::DEFAULT_REASONS]);
    }

    public static function updateReasons(PDO $pdo, array $user): never
    {
        Security::requireManagement($user);
        $body = Response::jsonBody();
        $reasons = array_values(array_unique(array_filter(array_map('trim', is_array($body['reasons'] ?? null) ? $body['reasons'] : []))));
        if (count($reasons) === 0) {
            Response::error('Provide at least one release reason.', 400);
        }
        $pdo->prepare("INSERT INTO system_settings (organization_id, setting_key, setting_value_json, updated_by, updated_at) VALUES (?, 'release_reasons', ?, ?, ?) ON DUPLICATE KEY UPDATE setting_value_json = VALUES(setting_value_json), updated_by = VALUES(updated_by), updated_at = VALUES(updated_at)")
            ->execute([$user['organization_id'], json_encode($reasons), $user['id'], Time::nowUtcDb()]);
        Response::json(['ok' => true, 'reasons' => $reasons]);
    }

    public static function listRequests(PDO $pdo, array $user): never
    {
        $authIds = Security::getAuthorizedClientIds($pdo, $user);
        if (count($authIds) === 0) {
            Response::json(['requests' => []]);
        }
        $clientId = !empty($_GET['clientId']) ? (int) $_GET['clientId'] : null;
        if ($clientId && !Security::userCanAccessClient($pdo, $user, $clientId)) {
            Response::error('Forbidden.', 403);
        }
        $scope = $clientId ? [$clientId] : $authIds;
        $ph = Database::placeholders($scope);
        $where = ['rr.organization_id = ?', "rr.client_id IN ({$ph})"];
        $params = array_merge([(int) $user['organization_id']], $scope);
        if ($user['role_code'] === 'EMPLOYEE') {
            $where[] = 'rr.employee_id = ?';
            $params[] = (int) $user['id'];
        }
        if (!empty($_GET['status'])) {
            $where[] = 'rr.status = ?';
            $params[] = trim((string) $_GET['status']);
        }
        $stmt = $pdo->prepare(
            "SELECT rr.*, c.agreement_id, c.customer_name, c.mobile_number, c.city, c.bucket,
                    c.principal_outstanding, c.emi_amount, c.last_contact_at, cl.name AS client_name,
                    emp.name AS employee_name, emp.email AS employee_email, rev.name AS reviewed_by_name,
                    (SELECT oh.assigned_at FROM case_ownership_history oh WHERE oh.case_id = c.id AND oh.owner_id = rr.employee_id AND oh.released_at IS NULL ORDER BY oh.id DESC LIMIT 1) AS active_assigned_at,
                    (SELECT COUNT(*) FROM payment_transactions pt WHERE pt.case_id = c.id) AS payment_count,
                    (SELECT COALESCE(SUM(pt.amount), 0) FROM payment_transactions pt WHERE pt.case_id = c.id AND pt.decision = 'PAID') AS paid_amount_dec
             FROM case_release_requests rr
             JOIN cases c ON c.id = rr.case_id JOIN clients cl ON cl.id = rr.client_id JOIN users emp ON emp.id = rr.employee_id LEFT JOIN users rev ON rev.id = rr.reviewed_by
             WHERE " . implode(' AND ', $where) . " ORDER BY CASE WHEN rr.status = 'PENDING' THEN 0 ELSE 1 END, rr.id DESC LIMIT 200"
        );
        $stmt->execute($params);
        $rows = array_map(static function ($r) {
            $r['principal_outstanding_paise'] = Money::decimalToPaise($r['principal_outstanding']);
            $r['emi_amount_paise'] = Money::decimalToPaise($r['emi_amount']);
            $r['paid_amount_paise'] = Money::decimalToPaise($r['paid_amount_dec']);
            unset($r['principal_outstanding'], $r['emi_amount'], $r['paid_amount_dec']);
            $r['submitted_at'] = Time::dbToIso((string) $r['submitted_at']);
            $r['reviewed_at'] = Time::dbToIso($r['reviewed_at'] ?? null);
            return $r;
        }, $stmt->fetchAll());
        Response::json(['requests' => $rows]);
    }

    public static function createRequest(PDO $pdo, array $user): never
    {
        $body = Response::jsonBody();
        $caseIds = !empty($body['caseIds']) && is_array($body['caseIds'])
            ? array_values(array_filter(array_map('intval', $body['caseIds'])))
            : (!empty($body['caseId']) ? [(int) $body['caseId']] : []);
        $reason = trim((string) ($body['releaseReason'] ?? ''));
        $remarks = trim((string) ($body['remarks'] ?? ''));
        $lastFeedback = trim((string) ($body['lastFeedback'] ?? ''));
        if (count($caseIds) === 0 || $reason === '' || $remarks === '' || $lastFeedback === '') {
            Response::error('Cases, releaseReason, remarks, and lastFeedback are mandatory.', 400);
        }

        $createdIds = Database::transaction(function (PDO $db) use ($user, $caseIds, $reason, $remarks, $lastFeedback) {
            $nowDb = Time::nowUtcDb();
            $ids = [];
            foreach ($caseIds as $caseId) {
                $s = $db->prepare('SELECT * FROM cases WHERE id = ? AND organization_id = ? FOR UPDATE');
                $s->execute([$caseId, $user['organization_id']]);
                $c = $s->fetch();
                if (!$c) {
                    throw new RuntimeException("Case #{$caseId} not found.");
                }
                if (!Security::userCanAccessClient($db, $user, (int) $c['client_id'])) {
                    throw new RuntimeException("Unauthorized client access for {$c['agreement_id']}.");
                }
                if ($user['role_code'] === 'EMPLOYEE' && (int) $c['current_owner_id'] !== (int) $user['id']) {
                    throw new RuntimeException("You are not the active owner of {$c['agreement_id']}.");
                }
                if ($c['case_status'] !== 'Active' || $c['current_owner_id'] === null) {
                    throw new RuntimeException("Case {$c['agreement_id']} status is \"{$c['case_status']}\" and cannot be submitted for release.");
                }
                $dup = $db->prepare("SELECT id FROM case_release_requests WHERE case_id = ? AND status = 'PENDING'");
                $dup->execute([$caseId]);
                if ($dup->fetch()) {
                    throw new RuntimeException("Case {$c['agreement_id']} already has a pending release request.");
                }

                $db->prepare("INSERT INTO case_release_requests (organization_id, client_id, case_id, employee_id, release_reason, remarks, last_feedback, status, submitted_at) VALUES (?, ?, ?, ?, ?, ?, ?, 'PENDING', ?)")
                    ->execute([$user['organization_id'], (int) $c['client_id'], $caseId, (int) $c['current_owner_id'], $reason, $remarks, $lastFeedback, $nowDb]);
                $reqId = (int) $db->lastInsertId();
                $ids[] = $reqId;

                $db->prepare("UPDATE cases SET case_status = 'Release Requested', last_feedback = ?, version = version + 1, updated_at = ? WHERE id = ?")
                    ->execute([$lastFeedback, $nowDb, $caseId]);
                $db->prepare("INSERT INTO case_status_history (organization_id, client_id, case_id, old_status, new_status, changed_by, reason, created_at) VALUES (?, ?, ?, 'Active', 'Release Requested', ?, ?, ?)")
                    ->execute([$user['organization_id'], (int) $c['client_id'], $caseId, $user['id'], "Release requested: {$reason}", $nowDb]);
                Audit::record($db, $user['organization_id'], (int) $c['client_id'], $user['id'], $user['role_code'], 'RELEASE_REQUESTED', 'case_release_request', $reqId, null, ['caseId' => $caseId, 'releaseReason' => $reason]);
            }
            return $ids;
        });
        Response::json(['ok' => true, 'requestIds' => $createdIds], 201);
    }

    public static function reviewRequest(PDO $pdo, array $user, int $reqId): never
    {
        Security::requireManagement($user);
        $body = Response::jsonBody();
        $decision = strtoupper(trim((string) ($body['decision'] ?? '')));
        $reviewRemarks = trim((string) ($body['reviewRemarks'] ?? ''));
        if (!in_array($decision, ['APPROVE', 'REJECT', 'CLARIFICATION_REQUESTED'], true)) {
            Response::error('Decision must be APPROVE, REJECT, or CLARIFICATION_REQUESTED.', 400);
        }

        Database::transaction(function (PDO $db) use ($user, $reqId, $decision, $reviewRemarks) {
            $orgId = (int) $user['organization_id'];
            $nowDb = Time::nowUtcDb();
            $rStmt = $db->prepare('SELECT * FROM case_release_requests WHERE id = ? AND organization_id = ? FOR UPDATE');
            $rStmt->execute([$reqId, $orgId]);
            $rr = $rStmt->fetch();
            if (!$rr || $rr['status'] !== 'PENDING') {
                throw new RuntimeException('Pending release request not found.');
            }
            $caseId = (int) $rr['case_id'];
            $cStmt = $db->prepare('SELECT * FROM cases WHERE id = ? FOR UPDATE');
            $cStmt->execute([$caseId]);
            $c = $cStmt->fetch();
            if (!$c) {
                throw new RuntimeException('Associated case not found.');
            }

            if ($decision === 'APPROVE') {
                $prevOwnerId = (int) ($c['current_owner_id'] ?: $rr['employee_id']);
                $db->prepare('UPDATE case_ownership_history SET released_at = ?, release_reference = ? WHERE case_id = ? AND released_at IS NULL')
                    ->execute([$nowDb, "RELEASE_{$reqId}", $caseId]);
                $lockedOrSettled = ($c['settlement_status'] === 'FULLY_SETTLED' || !empty($c['is_locked']));
                $nextStatus = $lockedOrSettled ? 'Restricted / Under Review' : 'Ready to Assign';
                $db->prepare('UPDATE cases SET current_owner_id = NULL, case_status = ?, version = version + 1, updated_at = ? WHERE id = ?')
                    ->execute([$nextStatus, $nowDb, $caseId]);
                $db->prepare("UPDATE case_release_requests SET status = 'APPROVED', reviewed_by = ?, reviewed_at = ?, review_remarks = ? WHERE id = ?")
                    ->execute([$user['id'], $nowDb, $reviewRemarks !== '' ? $reviewRemarks : null, $reqId]);
                $db->prepare('INSERT INTO case_release_history (organization_id, client_id, case_id, release_request_id, previous_owner_id, release_reason, approved_by, released_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
                    ->execute([$orgId, (int) $rr['client_id'], $caseId, $reqId, $prevOwnerId, (string) $rr['release_reason'], $user['id'], $nowDb]);
                $db->prepare('INSERT INTO case_status_history (organization_id, client_id, case_id, old_status, new_status, changed_by, reason, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
                    ->execute([$orgId, (int) $rr['client_id'], $caseId, (string) $c['case_status'], $nextStatus, $user['id'], "Release approved (#{$reqId})", $nowDb]);
            } else {
                $nextReqStatus = $decision === 'REJECT' ? 'REJECTED' : 'CLARIFICATION_REQUESTED';
                $db->prepare('UPDATE case_release_requests SET status = ?, reviewed_by = ?, reviewed_at = ?, review_remarks = ? WHERE id = ?')
                    ->execute([$nextReqStatus, $user['id'], $nowDb, $reviewRemarks !== '' ? $reviewRemarks : null, $reqId]);
                $db->prepare("UPDATE cases SET case_status = 'Active', version = version + 1, updated_at = ? WHERE id = ?")->execute([$nowDb, $caseId]);
                $db->prepare("INSERT INTO case_status_history (organization_id, client_id, case_id, old_status, new_status, changed_by, reason, created_at) VALUES (?, ?, ?, ?, 'Active', ?, ?, ?)")
                    ->execute([$orgId, (int) $rr['client_id'], $caseId, (string) $c['case_status'], $user['id'], "Release {$nextReqStatus}: {$reviewRemarks}", $nowDb]);
            }
            Audit::record($db, $orgId, (int) $rr['client_id'], $user['id'], $user['role_code'], "RELEASE_{$decision}", 'case_release_request', $reqId);
        });
        Response::json(['ok' => true]);
    }

    public static function resubmit(PDO $pdo, array $user, int $reqId): never
    {
        $body = Response::jsonBody();
        $reason = trim((string) ($body['releaseReason'] ?? ''));
        $remarks = trim((string) ($body['remarks'] ?? ''));
        $lastFeedback = trim((string) ($body['lastFeedback'] ?? ''));
        if ($reason === '' || $remarks === '' || $lastFeedback === '') {
            Response::error('Release reason, remarks, and last feedback are mandatory.', 400);
        }

        Database::transaction(function (PDO $db) use ($user, $reqId, $reason, $remarks, $lastFeedback) {
            $nowDb = Time::nowUtcDb();
            $rStmt = $db->prepare('SELECT * FROM case_release_requests WHERE id = ? AND organization_id = ? FOR UPDATE');
            $rStmt->execute([$reqId, $user['organization_id']]);
            $rr = $rStmt->fetch();
            if (!$rr || $rr['status'] !== 'CLARIFICATION_REQUESTED') {
                throw new RuntimeException('Clarification release request not found.');
            }
            $caseId = (int) $rr['case_id'];
            $cStmt = $db->prepare('SELECT * FROM cases WHERE id = ? FOR UPDATE');
            $cStmt->execute([$caseId]);
            $c = $cStmt->fetch();
            if (!$c || ($user['role_code'] === 'EMPLOYEE' && ((int) $rr['employee_id'] !== (int) $user['id'] || (int) $c['current_owner_id'] !== (int) $user['id']))) {
                throw new RuntimeException('Forbidden or invalid case state.');
            }
            $db->prepare("UPDATE case_release_requests SET release_reason = ?, remarks = ?, last_feedback = ?, status = 'PENDING', submitted_at = ? WHERE id = ?")
                ->execute([$reason, $remarks, $lastFeedback, $nowDb, $reqId]);
            $db->prepare("UPDATE cases SET case_status = 'Release Requested', last_feedback = ?, version = version + 1, updated_at = ? WHERE id = ?")
                ->execute([$lastFeedback, $nowDb, $caseId]);
            Audit::record($db, $user['organization_id'], (int) $c['client_id'], $user['id'], $user['role_code'], 'RELEASE_CLARIFICATION_RESUBMITTED', 'case_release_request', $reqId);
        });
        Response::json(['ok' => true]);
    }

    public static function readyPool(PDO $pdo, array $user): never
    {
        Security::requireManagement($user);
        $authIds = Security::getAuthorizedClientIds($pdo, $user);
        if (count($authIds) === 0) {
            Response::json(['rows' => [], 'totalPosPaise' => 0, 'facets' => ['buckets' => [], 'cities' => [], 'reasons' => [], 'previousExecutives' => []]]);
        }
        $clientId = !empty($_GET['clientId']) ? (int) $_GET['clientId'] : null;
        $scope = $clientId ? [$clientId] : $authIds;
        $ph = Database::placeholders($scope);
        $stmt = $pdo->prepare(
            "SELECT c.id, c.client_id, cl.name AS client_name, c.agreement_id, c.customer_name, c.city, c.bucket,
                    c.principal_outstanding, c.emi_amount, rh.previous_owner_id, prev_u.name AS previous_executive_name,
                    rh.release_reason, rh.released_at AS release_approved_at
             FROM cases c
             JOIN clients cl ON cl.id = c.client_id
             LEFT JOIN case_release_history rh ON rh.id = (SELECT MAX(rh2.id) FROM case_release_history rh2 WHERE rh2.case_id = c.id)
             LEFT JOIN users prev_u ON prev_u.id = rh.previous_owner_id
             WHERE c.organization_id = ? AND c.client_id IN ({$ph})
               AND c.case_status = 'Ready to Assign' AND c.settlement_status != 'FULLY_SETTLED'
               AND c.is_locked = 0 AND c.current_owner_id IS NULL
               AND NOT EXISTS (SELECT 1 FROM case_release_requests rr WHERE rr.case_id = c.id AND rr.status = 'PENDING')
             ORDER BY COALESCE(rh.released_at, c.updated_at) ASC"
        );
        $stmt->execute(array_merge([(int) $user['organization_id']], $scope));
        $rows = array_map(static function ($r) {
            $posPaise = Money::decimalToPaise($r['principal_outstanding']);
            $emiPaise = Money::decimalToPaise($r['emi_amount']);
            $refTime = $r['release_approved_at'] ? strtotime((string) $r['release_approved_at'] . ' UTC') : time();
            return [
                'id' => (int) $r['id'],
                'client_id' => (int) $r['client_id'],
                'client_name' => $r['client_name'],
                'agreement_id' => $r['agreement_id'],
                'customer_name' => $r['customer_name'],
                'city' => $r['city'],
                'bucket' => $r['bucket'],
                'principal_outstanding_paise' => $posPaise,
                'emi_amount_paise' => $emiPaise,
                'previous_owner_id' => $r['previous_owner_id'] ? (int) $r['previous_owner_id'] : null,
                'previous_executive_name' => $r['previous_executive_name'],
                'release_reason' => $r['release_reason'],
                'release_approved_at' => Time::dbToIso($r['release_approved_at'] ?? null),
                'days_in_ready_to_assign' => max(0, (int) floor((time() - $refTime) / 86400)),
            ];
        }, $stmt->fetchAll());
        Response::json([
            'rows' => $rows,
            'totalPosPaise' => array_sum(array_column($rows, 'principal_outstanding_paise')),
            'facets' => [
                'buckets' => array_values(array_unique(array_filter(array_column($rows, 'bucket')))),
                'cities' => array_values(array_unique(array_filter(array_column($rows, 'city')))),
                'reasons' => array_values(array_unique(array_filter(array_column($rows, 'release_reason')))),
                'previousExecutives' => [],
            ],
        ]);
    }
}
