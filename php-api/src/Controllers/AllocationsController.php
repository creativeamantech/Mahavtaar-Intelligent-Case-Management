<?php

declare(strict_types=1);

namespace App\Controllers;

use App\Core\Audit;
use App\Core\Database;
use App\Core\Money;
use App\Core\Response;
use App\Core\Security;
use App\Core\SpreadsheetParser;
use App\Core\Time;
use App\Services\AllocationEngine;
use PDO;
use RuntimeException;

final class AllocationsController
{
    private static function loadCandidateCases(PDO $pdo, int $orgId, int $clientId, array $selection): array
    {
        $where = ['c.organization_id = ?', 'c.client_id = ?'];
        $params = [$orgId, $clientId];

        if (!empty($selection['caseIds']) && is_array($selection['caseIds'])) {
            $ids = array_values(array_filter(array_map('intval', $selection['caseIds'])));
            if ($ids) {
                $where[] = 'c.id IN (' . Database::placeholders($ids) . ')';
                array_push($params, ...$ids);
            }
        } elseif (!empty($selection['agreementIds']) && is_array($selection['agreementIds'])) {
            $aggs = array_values(array_filter(array_map(static fn($s) => trim((string) $s), $selection['agreementIds'])));
            if ($aggs) {
                $where[] = 'c.agreement_id IN (' . Database::placeholders($aggs) . ')';
                array_push($params, ...$aggs);
            }
        } elseif (!empty($selection['filters']) && is_array($selection['filters'])) {
            $f = $selection['filters'];
            $as = (string) ($f['assignedState'] ?? '');
            if ($as === 'UNASSIGNED') {
                $where[] = "c.current_owner_id IS NULL AND c.case_status IN ('Unassigned', 'Ready to Assign')";
            } elseif ($as === 'READY_TO_ASSIGN') {
                $where[] = "c.case_status = 'Ready to Assign'";
            } elseif ($as === 'ASSIGNED') {
                $where[] = 'c.current_owner_id IS NOT NULL';
            }
            if (!empty($f['bucket'])) {
                $where[] = 'c.bucket = ?';
                $params[] = (string) $f['bucket'];
            }
            if (!empty($f['city'])) {
                $where[] = 'c.city = ?';
                $params[] = (string) $f['city'];
            }
            foreach ([
                'minPos' => ['c.principal_outstanding >= ?', true],
                'maxPos' => ['c.principal_outstanding <= ?', true],
                'minEmi' => ['c.emi_amount >= ?', true],
                'maxEmi' => ['c.emi_amount <= ?', true],
                'minForeclosure' => ['c.approximate_foreclosure_amount >= ?', true],
                'maxForeclosure' => ['c.approximate_foreclosure_amount <= ?', true],
            ] as $key => [$sql, $isMoney]) {
                if (isset($f[$key]) && trim((string) $f[$key]) !== '') {
                    $p = Money::requirePaise((string) $f[$key], $key, true);
                    $where[] = $sql;
                    $params[] = Money::paiseToDecimalString($p);
                }
            }
            if (isset($f['minAge']) && is_numeric($f['minAge'])) {
                $where[] = 'c.case_age_days >= ?';
                $params[] = (int) round((float) $f['minAge']);
            }
            if (isset($f['maxAge']) && is_numeric($f['maxAge'])) {
                $where[] = 'c.case_age_days <= ?';
                $params[] = (int) round((float) $f['maxAge']);
            }
            if (!empty($f['previousOwnerId'])) {
                $where[] = 'EXISTS (SELECT 1 FROM case_release_history rh WHERE rh.id = (SELECT MAX(id) FROM case_release_history WHERE case_id = c.id) AND rh.previous_owner_id = ?)';
                $params[] = (int) $f['previousOwnerId'];
            }
            if (!empty($f['releaseReason'])) {
                $where[] = 'EXISTS (SELECT 1 FROM case_release_history rh WHERE rh.id = (SELECT MAX(id) FROM case_release_history WHERE case_id = c.id) AND rh.release_reason = ?)';
                $params[] = (string) $f['releaseReason'];
            }
        }

        if (!empty($selection['excludeCaseIds']) && is_array($selection['excludeCaseIds'])) {
            $ex = array_values(array_filter(array_map('intval', $selection['excludeCaseIds'])));
            if ($ex) {
                $where[] = 'c.id NOT IN (' . Database::placeholders($ex) . ')';
                array_push($params, ...$ex);
            }
        }

        $stmt = $pdo->prepare(
            'SELECT c.id, c.agreement_id, c.customer_name, c.city, c.bucket,
                    c.emi_amount, c.principal_outstanding, c.approximate_foreclosure_amount,
                    c.case_age_days, c.current_owner_id, u.name AS current_owner_name,
                    c.case_status, c.settlement_status, c.is_locked, c.version
             FROM cases c LEFT JOIN users u ON u.id = c.current_owner_id
             WHERE ' . implode(' AND ', $where) . ' ORDER BY c.id ASC'
        );
        $stmt->execute($params);
        return array_map(static fn(array $r): array => [
            'id' => (int) $r['id'],
            'agreement_id' => (string) $r['agreement_id'],
            'customer_name' => (string) $r['customer_name'],
            'city' => $r['city'],
            'bucket' => $r['bucket'],
            'emi_amount_paise' => Money::decimalToPaise($r['emi_amount']),
            'principal_outstanding_paise' => Money::decimalToPaise($r['principal_outstanding']),
            'approximate_foreclosure_amount_paise' => Money::decimalToPaise($r['approximate_foreclosure_amount']),
            'case_age_days' => (int) $r['case_age_days'],
            'current_owner_id' => $r['current_owner_id'] !== null ? (int) $r['current_owner_id'] : null,
            'current_owner_name' => $r['current_owner_name'],
            'case_status' => (string) $r['case_status'],
            'settlement_status' => (string) $r['settlement_status'],
            'is_locked' => (int) $r['is_locked'],
            'version' => (int) $r['version'],
        ], $stmt->fetchAll());
    }

    private static function loadCandidateExecutives(PDO $pdo, int $orgId, int $clientId, array $execIds): array
    {
        if (count($execIds) === 0) {
            return [];
        }
        $ph = Database::placeholders($execIds);
        $stmt = $pdo->prepare(
            "SELECT u.id, u.name, u.email, u.city,
                    COALESCE(ecs.max_active_cases, 250) AS max_active_cases,
                    COALESCE(ecs.max_active_pos, 25000000.00) AS max_active_pos_dec,
                    COALESCE(ecs.default_weight, 1.00) AS default_weight,
                    ecs.eligible_cities_json, ecs.eligible_buckets_json,
                    COUNT(DISTINCT CASE WHEN c.case_status IN ('Active', 'Release Requested') THEN c.id END) AS current_active_cases,
                    COALESCE(SUM(CASE WHEN c.case_status IN ('Active', 'Release Requested') THEN c.principal_outstanding ELSE 0 END), 0) AS current_active_pos_dec
             FROM users u
             LEFT JOIN executive_capacity_settings ecs ON ecs.user_id = u.id
             LEFT JOIN cases c ON c.current_owner_id = u.id AND c.organization_id = u.organization_id
             WHERE u.organization_id = ? AND u.role_code = 'EMPLOYEE' AND u.is_active = 1
               AND u.id IN ({$ph})
               AND EXISTS (SELECT 1 FROM user_client_permissions ucp WHERE ucp.user_id = u.id AND ucp.client_id = ? AND ucp.can_view = 1)
             GROUP BY u.id ORDER BY u.name ASC"
        );
        $stmt->execute(array_merge([$orgId], $execIds, [$clientId]));
        return array_map(static fn(array $r): array => [
            'id' => (int) $r['id'],
            'name' => (string) $r['name'],
            'email' => (string) $r['email'],
            'city' => $r['city'],
            'current_active_cases' => (int) $r['current_active_cases'],
            'current_active_pos_paise' => Money::decimalToPaise($r['current_active_pos_dec']),
            'max_active_cases' => (int) $r['max_active_cases'],
            'max_active_pos_paise' => Money::decimalToPaise($r['max_active_pos_dec']),
            'default_weight' => (float) $r['default_weight'],
            'eligible_cities' => $r['eligible_cities_json'] ? json_decode((string) $r['eligible_cities_json'], true) : [],
            'eligible_buckets' => $r['eligible_buckets_json'] ? json_decode((string) $r['eligible_buckets_json'], true) : [],
        ], $stmt->fetchAll());
    }

    private static function savePreviewSnapshot(PDO $pdo, int $orgId, int $clientId, int $operatorId, string $method, array $config, array $assignments, array $summary): string
    {
        $token = sprintf('%s-%s-%s-%s-%s', bin2hex(random_bytes(4)), bin2hex(random_bytes(2)), bin2hex(random_bytes(2)), bin2hex(random_bytes(2)), bin2hex(random_bytes(6)));
        $versions = [];
        foreach ($assignments as $a) {
            $versions[(string) $a['caseId']] = (int) $a['version'];
        }
        $pdo->prepare('INSERT INTO allocation_preview_results (preview_token, organization_id, client_id, operator_id, method, config_json, case_versions_json, summary_json, assignments_json, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
            ->execute([$token, $orgId, $clientId, $operatorId, $method, json_encode($config), json_encode($versions), json_encode($summary), json_encode($assignments), Time::addMinutesDb(30), Time::nowUtcDb()]);
        return $token;
    }

    public static function filtersMeta(PDO $pdo, array $user): never
    {
        Security::requireManagement($user);
        $clientId = (int) ($_GET['clientId'] ?? 0);
        if (!$clientId || !Security::userCanAccessClient($pdo, $user, $clientId)) {
            Response::error('Valid authorized clientId is required.', 400);
        }
        $orgId = (int) $user['organization_id'];
        $q = static function (string $sql) use ($pdo, $orgId, $clientId): array {
            $s = $pdo->prepare($sql);
            $s->execute([$orgId, $clientId]);
            return $s->fetchAll();
        };
        Response::json([
            'buckets' => array_column($q("SELECT DISTINCT bucket FROM cases WHERE organization_id = ? AND client_id = ? AND bucket IS NOT NULL AND bucket != '' ORDER BY bucket ASC"), 'bucket'),
            'cities' => array_column($q("SELECT DISTINCT city FROM cases WHERE organization_id = ? AND client_id = ? AND city IS NOT NULL AND city != '' ORDER BY city ASC"), 'city'),
            'previousExecutives' => $q('SELECT DISTINCT u.id, u.name FROM case_release_history rh JOIN users u ON u.id = rh.previous_owner_id WHERE rh.organization_id = ? AND rh.client_id = ? ORDER BY u.name ASC'),
            'releaseReasons' => array_column($q("SELECT DISTINCT release_reason FROM case_release_history WHERE organization_id = ? AND client_id = ? AND release_reason IS NOT NULL AND release_reason != '' ORDER BY release_reason ASC"), 'release_reason'),
        ]);
    }

    public static function selectSummary(PDO $pdo, array $user): never
    {
        Security::requireManagement($user);
        $body = Response::jsonBody();
        $clientId = (int) ($body['clientId'] ?? 0);
        if (!$clientId || !Security::userCanAccessClient($pdo, $user, $clientId)) {
            Response::error('Valid authorized clientId is required.', 400);
        }
        $cases = self::loadCandidateCases($pdo, (int) $user['organization_id'], $clientId, is_array($body['selection'] ?? null) ? $body['selection'] : []);
        $totalPosPaise = array_sum(array_column($cases, 'principal_outstanding_paise'));
        $search = strtolower(trim((string) ($body['excludeSearch'] ?? '')));
        $filtered = $search !== ''
            ? array_values(array_filter($cases, static fn($c) => str_contains(strtolower($c['agreement_id']), $search) || str_contains(strtolower($c['customer_name']), $search) || str_contains(strtolower((string) ($c['city'] ?? '')), $search)))
            : $cases;
        Response::json(['selectedCount' => count($cases), 'totalPosPaise' => $totalPosPaise, 'sampleCases' => array_slice($filtered, 0, 120)]);
    }

    public static function preview(PDO $pdo, array $user): never
    {
        Security::requireManagement($user);
        $body = Response::jsonBody();
        $clientId = (int) ($body['clientId'] ?? 0);
        $method = (string) ($body['method'] ?? 'EQUAL');
        $execIds = array_values(array_filter(array_map('intval', is_array($body['executiveIds'] ?? null) ? $body['executiveIds'] : [])));
        $config = is_array($body['config'] ?? null) ? $body['config'] : [];

        if (!$clientId || !Security::userCanAccessClient($pdo, $user, $clientId)) {
            Response::error('Valid authorized clientId is required.', 400);
        }
        if (count($execIds) === 0) {
            Response::error('Select at least one authorized executive.', 400);
        }
        $cases = self::loadCandidateCases($pdo, (int) $user['organization_id'], $clientId, is_array($body['selection'] ?? null) ? $body['selection'] : []);
        if (count($cases) === 0) {
            Response::error('No matching cases found for the selected criteria.', 400);
        }
        $executives = self::loadCandidateExecutives($pdo, (int) $user['organization_id'], $clientId, $execIds);
        if (count($executives) === 0) {
            Response::error('Selected executives are inactive or not authorized for this client.', 400);
        }

        $preview = AllocationEngine::run($method, $cases, $executives, $config);
        $previewToken = self::savePreviewSnapshot(
            $pdo,
            (int) $user['organization_id'],
            $clientId,
            (int) $user['id'],
            $method,
            array_merge($config, ['resolvedSeed' => $preview['resolvedSeed'], 'importMethod' => 'SMART_ENGINE']),
            $preview['assignments'],
            [
                'perExecutive' => $preview['perExecutive'],
                'bucketDistribution' => $preview['bucketDistribution'],
                'cityDistribution' => $preview['cityDistribution'],
                'tierDistribution' => $preview['tierDistribution'],
            ]
        );

        Response::json(array_merge(['previewToken' => $previewToken], $preview, ['assignmentsPreview' => array_slice($preview['assignments'], 0, 100)]));
    }

    public static function commit(PDO $pdo, array $user): never
    {
        Security::requireManagement($user);
        $body = Response::jsonBody();
        $previewToken = trim((string) ($body['previewToken'] ?? ''));
        $strategyId = !empty($body['strategyId']) ? (int) $body['strategyId'] : null;
        if ($previewToken === '') {
            Response::error('previewToken is required to commit allocation.', 400);
        }

        $orgId = (int) $user['organization_id'];
        $pStmt = $pdo->prepare('SELECT * FROM allocation_preview_results WHERE preview_token = ? AND organization_id = ?');
        $pStmt->execute([$previewToken, $orgId]);
        $previewRow = $pStmt->fetch();
        if (!$previewRow) {
            Response::error('Allocation preview expired or not found. Please generate a new preview.', 404);
        }
        if ((string) $previewRow['expires_at'] <= Time::nowUtcDb()) {
            $pdo->prepare('DELETE FROM allocation_preview_results WHERE id = ?')->execute([(int) $previewRow['id']]);
            Response::error('Allocation preview expired. Please regenerate preview before committing.', 409);
        }

        $clientId = (int) $previewRow['client_id'];
        if (!Security::userCanAccessClient($pdo, $user, $clientId)) {
            Response::error('Forbidden: unauthorized client scope.', 403);
        }

        $assignments = json_decode((string) $previewRow['assignments_json'], true) ?: [];
        $expectedVersions = json_decode((string) $previewRow['case_versions_json'], true) ?: [];
        $config = json_decode((string) $previewRow['config_json'], true) ?: [];
        if (count($assignments) === 0) {
            Response::error('Cannot commit an empty allocation batch.', 400);
        }

        $res = Database::transaction(function (PDO $db) use ($orgId, $clientId, $user, $previewRow, $assignments, $expectedVersions, $config, $strategyId) {
            $nowDb = Time::nowUtcDb();
            $chkStmt = $db->prepare('SELECT id, agreement_id, version, case_status, settlement_status, is_locked, current_owner_id FROM cases WHERE id = ? AND organization_id = ? AND client_id = ? FOR UPDATE');
            foreach ($assignments as $a) {
                $chkStmt->execute([$a['caseId'], $orgId, $clientId]);
                $live = $chkStmt->fetch();
                if (!$live) {
                    throw new RuntimeException("Case {$a['agreementId']} no longer exists.");
                }
                if ((int) $live['version'] !== (int) ($expectedVersions[(string) $a['caseId']] ?? -1)) {
                    throw new RuntimeException("Case {$a['agreementId']} was modified concurrently since preview. Please regenerate preview.");
                }
                if ($live['case_status'] === 'Closed Settled' || $live['settlement_status'] === 'FULLY_SETTLED' || in_array($live['case_status'], ['Release Requested', 'Rollback Assigned', 'Rollback Closed'], true) || !empty($live['is_locked'])) {
                    throw new RuntimeException("Case {$a['agreementId']} is no longer eligible ({$live['case_status']}).");
                }
            }

            $totalPosPaise = array_sum(array_column($assignments, 'posPaise'));
            $db->prepare("INSERT INTO allocation_batches (organization_id, client_id, method, import_method, original_file_name, operator_id, strategy_id, config_json, total_cases, total_pos, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'COMMITTED', ?)")
                ->execute([
                    $orgId,
                    $clientId,
                    (string) $previewRow['method'],
                    (string) ($config['importMethod'] ?? 'SMART_ENGINE'),
                    $config['originalFileName'] ?? null,
                    $user['id'],
                    $strategyId,
                    (string) $previewRow['config_json'],
                    count($assignments),
                    Money::paiseToDecimalString((int) $totalPosPaise),
                    $nowDb,
                ]);
            $batchId = (int) $db->lastInsertId();

            $closeOwn = $db->prepare('UPDATE case_ownership_history SET released_at = ?, release_reference = ? WHERE case_id = ? AND released_at IS NULL');
            $insOwn = $db->prepare('INSERT INTO case_ownership_history (organization_id, client_id, case_id, owner_id, assigned_at, released_at, assignment_type, assigned_by, assignment_batch_id, created_at) VALUES (?, ?, ?, ?, ?, NULL, ?, ?, ?, ?)');
            $updCase = $db->prepare("UPDATE cases SET current_owner_id = ?, case_status = 'Active', version = version + 1, updated_at = ? WHERE id = ?");
            $insStatus = $db->prepare("INSERT INTO case_status_history (organization_id, client_id, case_id, old_status, new_status, changed_by, reason, created_at) VALUES (?, ?, ?, ?, 'Active', ?, ?, ?)");
            $insItem = $db->prepare("INSERT INTO allocation_batch_items (batch_id, case_id, agreement_id, previous_owner_id, new_owner_id, assigned_pos, metric_tier, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, 'ASSIGNED', ?)");

            $execStats = [];
            foreach ($assignments as $a) {
                if ($a['previousOwnerId'] !== null) {
                    $closeOwn->execute([$nowDb, "BATCH_{$batchId}", $a['caseId']]);
                }
                $insOwn->execute([$orgId, $clientId, $a['caseId'], $a['newOwnerId'], $nowDb, (string) $previewRow['method'], $user['id'], $batchId, $nowDb]);
                $updCase->execute([$a['newOwnerId'], $nowDb, $a['caseId']]);
                $insStatus->execute([$orgId, $clientId, $a['caseId'], $a['previousOwnerId'] !== null ? 'Active' : 'Unassigned', $user['id'], "Allocated via {$previewRow['method']} (Batch #{$batchId})", $nowDb]);
                $insItem->execute([$batchId, $a['caseId'], $a['agreementId'], $a['previousOwnerId'], $a['newOwnerId'], Money::paiseToDecimalString((int) $a['posPaise']), $a['metricTier'], $nowDb]);

                $eid = (int) $a['newOwnerId'];
                $execStats[$eid] ??= ['count' => 0, 'posPaise' => 0];
                $execStats[$eid]['count'] += 1;
                $execStats[$eid]['posPaise'] += (int) $a['posPaise'];
            }

            $insExec = $db->prepare('INSERT INTO allocation_executives (batch_id, executive_id, assigned_count, assigned_pos) VALUES (?, ?, ?, ?)');
            foreach ($execStats as $eid => $st) {
                $insExec->execute([$batchId, $eid, $st['count'], Money::paiseToDecimalString($st['posPaise'])]);
            }

            $db->prepare('DELETE FROM allocation_preview_results WHERE id = ?')->execute([(int) $previewRow['id']]);
            Audit::record($db, $orgId, $clientId, $user['id'], $user['role_code'], 'ALLOCATION_COMMITTED', 'allocation_batch', $batchId, null, ['method' => $previewRow['method'], 'totalCases' => count($assignments), 'totalPosPaise' => $totalPosPaise]);

            return ['batchId' => $batchId, 'totalCases' => count($assignments), 'totalPosPaise' => $totalPosPaise];
        });

        Response::json(array_merge(['ok' => true], $res));
    }

    public static function bulkTemplate(): never
    {
        Response::csv('bulk_assignment_template.csv', ['Agreement ID,Executive Name', 'AGR187329826,Rahul Sharma', 'AGR187329827,Amit Verma']);
    }

    public static function bulkParse(PDO $pdo, array $user): never
    {
        Security::requireManagement($user);
        $clientId = (int) ($_POST['clientId'] ?? 0);
        if (!$clientId || !Security::userCanAccessClient($pdo, $user, $clientId)) {
            Response::error('Valid authorized clientId is required.', 400);
        }
        if (empty($_FILES['file']) || ($_FILES['file']['error'] ?? UPLOAD_ERR_NO_FILE) !== UPLOAD_ERR_OK) {
            Response::error('Please upload an Excel or CSV file.', 400);
        }
        $bytes = file_get_contents($_FILES['file']['tmp_name']);
        $fileName = (string) $_FILES['file']['name'];
        $parsed = SpreadsheetParser::parse((string) $bytes, $fileName);
        $headers = $parsed['headers'];
        $agrC = array_values(array_filter($headers, static fn($k) => preg_match('/agreement|lan|account|loan/i', $k) === 1));
        $execC = array_values(array_filter($headers, static fn($k) => preg_match('/executive|owner|employee|agent|user/i', $k) === 1));
        Response::json([
            'fileName' => $fileName,
            'totalRows' => count($parsed['rows']),
            'headers' => $headers,
            'sampleRows' => array_slice($parsed['rows'], 0, 6),
            'suggestedMapping' => ['agreementCol' => $agrC[0] ?? ($headers[0] ?? ''), 'executiveCol' => $execC[0] ?? ($headers[1] ?? '')],
            'ambiguous' => count($agrC) !== 1 || count($execC) > 1,
        ]);
    }

    public static function bulkValidate(PDO $pdo, array $user): never
    {
        Security::requireManagement($user);
        $src = !empty($_POST) ? $_POST : Response::jsonBody();
        $clientId = (int) ($src['clientId'] ?? 0);
        $mode = (string) ($src['mode'] ?? 'PASTE');
        $allowReassign = ($src['allowReassign'] ?? false) === true || ($src['allowReassign'] ?? '') === 'true';
        $defaultExecId = !empty($src['defaultExecutiveId']) ? (int) $src['defaultExecutiveId'] : null;
        $stripInvalid = ($src['stripInvalid'] ?? false) === true || ($src['stripInvalid'] ?? '') === 'true';
        if (!$clientId || !Security::userCanAccessClient($pdo, $user, $clientId)) {
            Response::error('Valid authorized clientId is required.', 400);
        }

        $parsedPairs = [];
        $fileName = null;
        if ($mode === 'EXCEL') {
            if (empty($_FILES['file']) || ($_FILES['file']['error'] ?? UPLOAD_ERR_NO_FILE) !== UPLOAD_ERR_OK) {
                Response::error('Please upload an Excel or CSV file.', 400);
            }
            $fileName = (string) $_FILES['file']['name'];
            $parsed = SpreadsheetParser::parse((string) file_get_contents($_FILES['file']['tmp_name']), $fileName);
            $agrCol = (string) ($src['agreementCol'] ?? '');
            $execCol = (string) ($src['executiveCol'] ?? '');
            foreach ($parsed['rows'] as $idx => $r) {
                $keys = array_keys($r);
                $ak = ($agrCol && isset($r[$agrCol])) ? $agrCol : ($keys[0] ?? '');
                $ek = ($execCol && isset($r[$execCol])) ? $execCol : ($keys[1] ?? '');
                $parsedPairs[] = ['rowNumber' => $idx + 2, 'agreementId' => trim((string) ($r[$ak] ?? '')), 'executiveName' => trim((string) ($r[$ek] ?? ''))];
            }
        } else {
            $lines = array_values(array_filter(array_map('trim', preg_split('/\r?\n/', trim((string) ($src['pasteText'] ?? ''))) ?: [])));
            foreach ($lines as $idx => $line) {
                if ($idx === 0 && preg_match('/agreement/i', $line) && preg_match('/executive|owner|name/i', $line)) {
                    continue;
                }
                $parts = str_contains($line, "\t") ? explode("\t", $line) : (str_contains($line, ',') ? explode(',', $line) : [$line]);
                $parsedPairs[] = ['rowNumber' => $idx + 1, 'agreementId' => trim((string) ($parts[0] ?? '')), 'executiveName' => trim((string) ($parts[1] ?? ''))];
            }
        }
        if (count($parsedPairs) === 0) {
            Response::error('No rows detected to validate.', 400);
        }

        $orgId = (int) $user['organization_id'];
        $uStmt = $pdo->prepare('SELECT id, name, email, role_code, is_active FROM users WHERE organization_id = ?');
        $uStmt->execute([$orgId]);
        $allUsers = $uStmt->fetchAll();

        $pStmt = $pdo->prepare('SELECT user_id FROM user_client_permissions WHERE organization_id = ? AND client_id = ? AND can_view = 1');
        $pStmt->execute([$orgId, $clientId]);
        $authUsers = array_flip(array_column($pStmt->fetchAll(), 'user_id'));

        $selCase = $pdo->prepare('SELECT c.*, u.name AS current_owner_name FROM cases c LEFT JOIN users u ON u.id = c.current_owner_id WHERE c.organization_id = ? AND c.client_id = ? AND c.agreement_id = ?');
        $seen = [];
        $validAssignments = [];
        $errors = [];

        foreach ($parsedPairs as $row) {
            if ($row['agreementId'] === '') {
                $errors[] = array_merge($row, ['errorCode' => 'INVALID_DATA', 'errorMessage' => 'Agreement ID is blank']);
                continue;
            }
            if (isset($seen[$row['agreementId']])) {
                $errors[] = array_merge($row, ['errorCode' => 'DUPLICATE_AGREEMENT', 'errorMessage' => "Duplicate Agreement ID \"{$row['agreementId']}\" in batch"]);
                continue;
            }
            $seen[$row['agreementId']] = true;
            $selCase->execute([$orgId, $clientId, $row['agreementId']]);
            $c = $selCase->fetch();
            if (!$c) {
                $errors[] = array_merge($row, ['errorCode' => 'AGREEMENT_NOT_FOUND', 'errorMessage' => 'Agreement ID not found for selected client']);
                continue;
            }
            if ($c['case_status'] === 'Closed Settled' || $c['settlement_status'] === 'FULLY_SETTLED') {
                $errors[] = array_merge($row, ['errorCode' => 'CASE_SETTLED', 'errorMessage' => 'Case is already closed & settled (FULLY_SETTLED)']);
                continue;
            }
            if (in_array($c['case_status'], ['Rollback Assigned', 'Rollback Closed'], true) || !empty($c['is_locked'])) {
                $errors[] = array_merge($row, ['errorCode' => 'ROLLBACK_LOCKED', 'errorMessage' => 'Case is rollback-locked']);
                continue;
            }
            if ($c['case_status'] === 'Release Requested') {
                $errors[] = array_merge($row, ['errorCode' => 'PENDING_RELEASE', 'errorMessage' => 'Case has pending release request']);
                continue;
            }
            if (!$allowReassign && $c['current_owner_id'] !== null) {
                $errors[] = array_merge($row, ['errorCode' => 'ALREADY_ASSIGNED', 'errorMessage' => 'Case already assigned to ' . ($c['current_owner_name'] ?: 'executive')]);
                continue;
            }

            $exec = null;
            if ($row['executiveName'] !== '') {
                $q = strtolower($row['executiveName']);
                foreach ($allUsers as $u) {
                    if (strtolower((string) $u['name']) === $q || strtolower((string) $u['email']) === $q) {
                        $exec = $u;
                        break;
                    }
                }
            } elseif ($defaultExecId !== null) {
                foreach ($allUsers as $u) {
                    if ((int) $u['id'] === $defaultExecId) {
                        $exec = $u;
                        break;
                    }
                }
            }
            if (!$exec) {
                $errors[] = array_merge($row, ['errorCode' => 'EXECUTIVE_NOT_FOUND', 'errorMessage' => 'Executive not found']);
                continue;
            }
            if ($exec['role_code'] !== 'EMPLOYEE' || !(int) $exec['is_active'] || !isset($authUsers[(int) $exec['id']])) {
                $errors[] = array_merge($row, ['errorCode' => 'EXECUTIVE_UNAUTHORIZED', 'errorMessage' => "Executive \"{$exec['name']}\" is inactive or unauthorized"]);
                continue;
            }
            $validAssignments[] = [
                'caseId' => (int) $c['id'],
                'agreementId' => (string) $c['agreement_id'],
                'customerName' => (string) $c['customer_name'],
                'city' => $c['city'],
                'bucket' => $c['bucket'],
                'posPaise' => Money::decimalToPaise($c['principal_outstanding']),
                'previousOwnerId' => $c['current_owner_id'] !== null ? (int) $c['current_owner_id'] : null,
                'previousOwnerName' => $c['current_owner_name'],
                'newOwnerId' => (int) $exec['id'],
                'newOwnerName' => (string) $exec['name'],
                'metricTier' => null,
                'version' => (int) $c['version'],
            ];
        }

        $previewToken = null;
        $failedBatchId = null;
        $methodLabel = $mode === 'EXCEL' ? 'BULK_EXCEL' : 'BULK_PASTE';
        if (count($errors) > 0 && !$stripInvalid) {
            $failedBatchId = Database::transaction(function (PDO $db) use ($orgId, $clientId, $user, $methodLabel, $fileName, $parsedPairs, $errors) {
                $nowDb = Time::nowUtcDb();
                $db->prepare("INSERT INTO allocation_batches (organization_id, client_id, method, import_method, original_file_name, operator_id, config_json, total_cases, total_pos, status, error_summary, created_at) VALUES (?, ?, ?, ?, ?, ?, '{}', ?, 0.00, 'FAILED', ?, ?)")
                    ->execute([$orgId, $clientId, $methodLabel, $methodLabel, $fileName, $user['id'], count($parsedPairs), count($errors) . ' validation error(s)', $nowDb]);
                $fid = (int) $db->lastInsertId();
                $errStmt = $db->prepare('INSERT INTO allocation_batch_errors (batch_id, row_number, agreement_id, error_message, raw_json, created_at) VALUES (?, ?, ?, ?, ?, ?)');
                foreach ($errors as $e) {
                    $errStmt->execute([$fid, $e['rowNumber'], $e['agreementId'] ?: null, $e['errorMessage'], json_encode(['executive_name' => $e['executiveName'], 'error_code' => $e['errorCode']]), $nowDb]);
                }
                return $fid;
            });
        } elseif (count($validAssignments) > 0) {
            $previewToken = self::savePreviewSnapshot($pdo, $orgId, $clientId, (int) $user['id'], $methodLabel, ['importMethod' => $methodLabel, 'originalFileName' => $fileName], $validAssignments, ['totalValid' => count($validAssignments)]);
        }

        Response::json([
            'totalRows' => count($parsedPairs),
            'validCount' => count($validAssignments),
            'errorCount' => count($errors),
            'totalValidPosPaise' => array_sum(array_column($validAssignments, 'posPaise')),
            'validAssignments' => array_slice($validAssignments, 0, 100),
            'errors' => $errors,
            'previewToken' => $previewToken,
            'failedBatchId' => $failedBatchId,
        ]);
    }

    public static function listStrategies(PDO $pdo, array $user): never
    {
        Security::requireManagement($user);
        $stmt = $pdo->prepare('SELECT s.*, u.name AS created_by_name, cl.name AS client_name FROM allocation_strategies s JOIN users u ON u.id = s.created_by LEFT JOIN clients cl ON cl.id = s.client_id WHERE s.organization_id = ? ORDER BY s.updated_at DESC');
        $stmt->execute([$user['organization_id']]);
        $strategies = array_map(static function ($r) {
            $r['config'] = json_decode((string) ($r['config_json'] ?: '{}'), true);
            $r['rules'] = [];
            return $r;
        }, $stmt->fetchAll());
        Response::json(['strategies' => $strategies]);
    }

    public static function saveStrategy(PDO $pdo, array $user): never
    {
        Security::requireManagement($user);
        $body = Response::jsonBody();
        $name = trim((string) ($body['name'] ?? ''));
        $method = trim((string) ($body['method'] ?? ''));
        if ($name === '' || $method === '') {
            Response::error('Strategy name and allocation method are required.', 400);
        }
        $config = is_array($body['config'] ?? null) ? $body['config'] : [];
        unset($config['filters']['caseIds'], $config['filters']['excludeCaseIds']);
        $nowDb = Time::nowUtcDb();
        $pdo->prepare('INSERT INTO allocation_strategies (organization_id, client_id, name, description, method, config_json, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
            ->execute([$user['organization_id'], !empty($body['clientId']) ? (int) $body['clientId'] : null, $name, $body['description'] ?? null, $method, json_encode($config), $user['id'], $nowDb, $nowDb]);
        Response::json(['id' => (int) $pdo->lastInsertId()], 201);
    }

    public static function deleteStrategy(PDO $pdo, array $user, int $id): never
    {
        Security::requireManagement($user);
        $stmt = $pdo->prepare('DELETE FROM allocation_strategies WHERE id = ? AND organization_id = ?');
        $stmt->execute([$id, $user['organization_id']]);
        if ($stmt->rowCount() === 0) {
            Response::error('Strategy template not found.', 404);
        }
        Response::json(['ok' => true]);
    }

    public static function listBatches(PDO $pdo, array $user): never
    {
        Security::requireManagement($user);
        $stmt = $pdo->prepare('SELECT ab.*, u.name AS operator_name, cl.name AS client_name FROM allocation_batches ab JOIN users u ON u.id = ab.operator_id JOIN clients cl ON cl.id = ab.client_id WHERE ab.organization_id = ? ORDER BY ab.id DESC LIMIT 30');
        $stmt->execute([$user['organization_id']]);
        $batches = array_map(static function ($b) {
            $b['total_pos_paise'] = Money::decimalToPaise($b['total_pos']);
            $b['created_at'] = Time::dbToIso((string) $b['created_at']);
            return $b;
        }, $stmt->fetchAll());
        Response::json(['batches' => $batches]);
    }

    public static function getBatchDetail(PDO $pdo, array $user, int $batchId): never
    {
        Security::requireManagement($user);
        $stmt = $pdo->prepare('SELECT ab.*, u.name AS operator_name, cl.name AS client_name FROM allocation_batches ab JOIN users u ON u.id = ab.operator_id JOIN clients cl ON cl.id = ab.client_id WHERE ab.id = ? AND ab.organization_id = ?');
        $stmt->execute([$batchId, $user['organization_id']]);
        $batch = $stmt->fetch();
        if (!$batch) {
            Response::error('Allocation batch not found.', 404);
        }
        $batch['total_pos_paise'] = Money::decimalToPaise($batch['total_pos']);

        $iStmt = $pdo->prepare('SELECT abi.*, prev_u.name AS previous_owner_name, new_u.name AS new_owner_name FROM allocation_batch_items abi LEFT JOIN users prev_u ON prev_u.id = abi.previous_owner_id LEFT JOIN users new_u ON new_u.id = abi.new_owner_id WHERE abi.batch_id = ? ORDER BY abi.id ASC LIMIT 200');
        $iStmt->execute([$batchId]);
        $items = array_map(static function ($i) {
            $i['assigned_pos_paise'] = Money::decimalToPaise($i['assigned_pos']);
            return $i;
        }, $iStmt->fetchAll());

        $eStmt = $pdo->prepare('SELECT * FROM allocation_batch_errors WHERE batch_id = ? ORDER BY id ASC LIMIT 500');
        $eStmt->execute([$batchId]);
        $errors = array_map(static function ($e) {
            $raw = json_decode((string) ($e['raw_json'] ?: '{}'), true) ?: [];
            $e['executive_name'] = $raw['executive_name'] ?? null;
            $e['error_code'] = $raw['error_code'] ?? 'VALIDATION_ERROR';
            return $e;
        }, $eStmt->fetchAll());

        $xStmt = $pdo->prepare('SELECT ae.*, u.name AS executive_name FROM allocation_executives ae JOIN users u ON u.id = ae.executive_id WHERE ae.batch_id = ? ORDER BY ae.assigned_pos DESC');
        $xStmt->execute([$batchId]);
        $execs = array_map(static function ($x) {
            $x['assigned_pos_paise'] = Money::decimalToPaise($x['assigned_pos']);
            return $x;
        }, $xStmt->fetchAll());

        Response::json(['batch' => $batch, 'items' => $items, 'errors' => $errors, 'executives' => $execs]);
    }

    public static function exportBatchErrors(PDO $pdo, array $user, int $batchId): never
    {
        Security::requireManagement($user);
        $chk = $pdo->prepare('SELECT id FROM allocation_batches WHERE id = ? AND organization_id = ?');
        $chk->execute([$batchId, $user['organization_id']]);
        if (!$chk->fetch()) {
            Response::error('Allocation batch not found.', 404);
        }
        $stmt = $pdo->prepare('SELECT row_number, agreement_id, error_message, raw_json FROM allocation_batch_errors WHERE batch_id = ? ORDER BY id ASC');
        $stmt->execute([$batchId]);
        $lines = ['Row Number,Agreement ID,Executive Name,Error Code,Error Message'];
        foreach ($stmt->fetchAll() as $e) {
            $raw = json_decode((string) ($e['raw_json'] ?: '{}'), true) ?: [];
            $lines[] = implode(',', array_map([Security::class, 'sanitizeCsvCell'], [
                $e['row_number'],
                $e['agreement_id'] ?? '',
                $raw['executive_name'] ?? '',
                $raw['error_code'] ?? 'VALIDATION_ERROR',
                $e['error_message'],
            ]));
        }
        Response::csv("bulk_allocation_errors_{$batchId}.csv", $lines);
    }
}
