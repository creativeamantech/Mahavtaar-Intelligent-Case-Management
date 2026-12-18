<?php

declare(strict_types=1);

namespace App\Controllers;

use App\Core\Audit;
use App\Core\Config;
use App\Core\Database;
use App\Core\Money;
use App\Core\Response;
use App\Core\Security;
use App\Core\Time;
use PDO;
use RuntimeException;
use Throwable;

final class CasesController
{
    private static function buildCaseWhere(PDO $pdo, array $user): array
    {
        $authIds = Security::getAuthorizedClientIds($pdo, $user);
        $where = ['c.organization_id = ?'];
        $params = [(int) $user['organization_id']];

        if (count($authIds) === 0) {
            return ['whereSql' => '1 = 0', 'params' => [], 'forbidden' => false];
        }

        $clientId = isset($_GET['clientId']) && $_GET['clientId'] !== '' ? (int) $_GET['clientId'] : null;
        if ($clientId !== null) {
            if (!Security::userCanAccessClient($pdo, $user, $clientId)) {
                return ['whereSql' => '1 = 0', 'params' => [], 'forbidden' => true];
            }
            $where[] = 'c.client_id = ?';
            $params[] = $clientId;
        } else {
            $ph = Database::placeholders($authIds);
            $where[] = "c.client_id IN ({$ph})";
            array_push($params, ...$authIds);
        }

        if ($user['role_code'] === 'EMPLOYEE') {
            $where[] = "c.current_owner_id = ? AND c.case_status IN ('Active', 'Release Requested')";
            $params[] = (int) $user['id'];
        }

        $assignedState = strtoupper(trim((string) ($_GET['assignedState'] ?? '')));
        if ($assignedState === 'ASSIGNED') {
            $where[] = 'c.current_owner_id IS NOT NULL';
        } elseif ($assignedState === 'UNASSIGNED') {
            $where[] = "c.current_owner_id IS NULL AND c.case_status IN ('Unassigned', 'Ready to Assign')";
        } elseif ($assignedState === 'READY_TO_ASSIGN') {
            $where[] = "c.case_status = 'Ready to Assign'";
        }

        $bucket = trim((string) ($_GET['bucket'] ?? ''));
        if ($bucket !== '') {
            $where[] = 'c.bucket = ?';
            $params[] = $bucket;
        }

        $city = trim((string) ($_GET['city'] ?? ''));
        if ($city !== '') {
            $where[] = 'c.city = ?';
            $params[] = $city;
        }

        $caseStatus = trim((string) ($_GET['caseStatus'] ?? ''));
        if ($caseStatus !== '') {
            $where[] = 'c.case_status = ?';
            $params[] = $caseStatus;
        }

        $settlementStatus = strtoupper(trim((string) ($_GET['settlementStatus'] ?? '')));
        if ($settlementStatus !== '') {
            $where[] = 'c.settlement_status = ?';
            $params[] = $settlementStatus;
        }

        $paidState = strtoupper(trim((string) ($_GET['paidState'] ?? '')));
        if (in_array($paidState, ['PAID', 'FULLY_SETTLED', 'SETTLED'], true)) {
            $where[] = "c.settlement_status = 'FULLY_SETTLED'";
        } elseif ($paidState === 'PARTIALLY_PAID') {
            $where[] = "c.settlement_status = 'PARTIALLY_PAID'";
        } elseif ($paidState === 'UNPAID') {
            $where[] = "c.settlement_status = 'UNPAID'";
        } elseif ($paidState === 'PENDING_REVIEW') {
            $where[] = "EXISTS (SELECT 1 FROM payment_transactions pt WHERE pt.case_id = c.id AND pt.decision = 'PENDING_REVIEW')";
        } elseif (in_array($paidState, ['PENDING_SETTLEMENT', 'PENDING_SETTLEMENT_REVIEW'], true)) {
            $where[] = "c.settlement_status = 'PENDING_SETTLEMENT_REVIEW'";
        } elseif ($paidState === 'DISCREPANCY') {
            $where[] = 'c.settlement_discrepancy_flag = 1';
        } elseif ($paidState === 'ROLLBACK') {
            $where[] = "c.case_status IN ('Rollback Assigned', 'Rollback Closed')";
        }

        $ownerId = isset($_GET['ownerId']) && $_GET['ownerId'] !== '' ? (int) $_GET['ownerId'] : null;
        if ($ownerId !== null && $user['role_code'] === 'MANAGEMENT' && $assignedState !== 'UNASSIGNED') {
            $where[] = 'c.current_owner_id = ?';
            $params[] = $ownerId;
        }

        if (isset($_GET['minPos']) && trim((string) $_GET['minPos']) !== '') {
            $p = Money::parseToPaise($_GET['minPos']);
            if ($p !== null) {
                $where[] = 'c.principal_outstanding >= ?';
                $params[] = Money::paiseToDecimalString($p);
            }
        }
        if (isset($_GET['maxPos']) && trim((string) $_GET['maxPos']) !== '') {
            $p = Money::parseToPaise($_GET['maxPos']);
            if ($p !== null) {
                $where[] = 'c.principal_outstanding <= ?';
                $params[] = Money::paiseToDecimalString($p);
            }
        }
        if (isset($_GET['minEmi']) && trim((string) $_GET['minEmi']) !== '') {
            $p = Money::parseToPaise($_GET['minEmi']);
            if ($p !== null) {
                $where[] = 'c.emi_amount >= ?';
                $params[] = Money::paiseToDecimalString($p);
            }
        }
        if (isset($_GET['maxEmi']) && trim((string) $_GET['maxEmi']) !== '') {
            $p = Money::parseToPaise($_GET['maxEmi']);
            if ($p !== null) {
                $where[] = 'c.emi_amount <= ?';
                $params[] = Money::paiseToDecimalString($p);
            }
        }

        if (isset($_GET['minAge']) && is_numeric($_GET['minAge'])) {
            $where[] = 'c.case_age_days >= ?';
            $params[] = (int) round((float) $_GET['minAge']);
        }
        if (isset($_GET['maxAge']) && is_numeric($_GET['maxAge'])) {
            $where[] = 'c.case_age_days <= ?';
            $params[] = (int) round((float) $_GET['maxAge']);
        }

        $agreementIdsRaw = trim((string) ($_GET['agreementIds'] ?? ''));
        if ($agreementIdsRaw !== '') {
            $list = array_slice(array_values(array_unique(array_filter(array_map('trim', explode(',', $agreementIdsRaw))))), 0, 500);
            if (count($list) > 0) {
                $ph = Database::placeholders($list);
                $where[] = "c.agreement_id IN ({$ph})";
                array_push($params, ...$list);
            }
        }

        $search = trim((string) ($_GET['search'] ?? ''));
        if ($search !== '') {
            $q = "%{$search}%";
            $where[] = "(c.agreement_id LIKE ? OR c.customer_name LIKE ? OR COALESCE(c.mobile_number, '') LIKE ? OR COALESCE(c.city, '') LIKE ? OR COALESCE(u.name, '') LIKE ? OR cl.name LIKE ?)";
            array_push($params, $q, $q, $q, $q, $q, $q);
        }

        return ['whereSql' => implode(' AND ', $where), 'params' => $params, 'forbidden' => false];
    }

    private static function mapCaseRow(array $r): array
    {
        return [
            'id' => (int) $r['id'],
            'organization_id' => (int) $r['organization_id'],
            'client_id' => (int) $r['client_id'],
            'client_name' => $r['client_name'] ?? null,
            'client_code' => $r['client_code'] ?? null,
            'agreement_id' => (string) $r['agreement_id'],
            'customer_name' => (string) $r['customer_name'],
            'mobile_number' => $r['mobile_number'],
            'city' => $r['city'],
            'bucket' => $r['bucket'],
            'emi_amount_paise' => Money::decimalToPaise($r['emi_amount']),
            'principal_outstanding_paise' => Money::decimalToPaise($r['principal_outstanding']),
            'approximate_foreclosure_amount_paise' => Money::decimalToPaise($r['approximate_foreclosure_amount']),
            'current_owner_id' => $r['current_owner_id'] !== null ? (int) $r['current_owner_id'] : null,
            'owner_name' => $r['owner_name'] ?? null,
            'owner_email' => $r['owner_email'] ?? null,
            'case_status' => (string) $r['case_status'],
            'settlement_status' => (string) $r['settlement_status'],
            'is_locked' => (int) $r['is_locked'],
            'settlement_discrepancy_flag' => (int) ($r['settlement_discrepancy_flag'] ?? 0),
            'case_age_days' => (int) $r['case_age_days'],
            'version' => (int) $r['version'],
            'last_feedback' => $r['last_feedback'],
            'last_contact_at' => Time::dbToIso($r['last_contact_at'] ?? null),
            'assigned_at' => Time::dbToIso($r['assigned_at'] ?? null),
            'created_at' => Time::dbToIso((string) $r['created_at']),
            'updated_at' => Time::dbToIso((string) $r['updated_at']),
        ];
    }

    public static function listCases(PDO $pdo, array $user): never
    {
        $scope = self::buildCaseWhere($pdo, $user);
        if ($scope['forbidden']) {
            Response::error('Forbidden: unauthorized client scope.', 403);
        }

        $page = max(1, (int) ($_GET['page'] ?? 1));
        $pageSize = min(100, max(10, (int) ($_GET['pageSize'] ?? 25)));
        $sortMap = [
            'agreement_id' => 'c.agreement_id',
            'customer_name' => 'c.customer_name',
            'city' => 'c.city',
            'bucket' => 'c.bucket',
            'emi_amount_paise' => 'c.emi_amount',
            'principal_outstanding_paise' => 'c.principal_outstanding',
            'case_age_days' => 'c.case_age_days',
            'case_status' => 'c.case_status',
            'updated_at' => 'c.updated_at',
        ];
        $sortCol = $sortMap[(string) ($_GET['sortBy'] ?? '')] ?? 'c.updated_at';
        $sortDir = strtoupper((string) ($_GET['sortDir'] ?? 'DESC')) === 'ASC' ? 'ASC' : 'DESC';

        $cntStmt = $pdo->prepare(
            "SELECT COUNT(*) AS cnt, COALESCE(SUM(c.principal_outstanding), 0) AS total_pos
             FROM cases c
             JOIN clients cl ON cl.id = c.client_id
             LEFT JOIN users u ON u.id = c.current_owner_id
             WHERE {$scope['whereSql']}"
        );
        $cntStmt->execute($scope['params']);
        $cntRow = $cntStmt->fetch();

        $offset = ($page - 1) * $pageSize;
        $stmt = $pdo->prepare(
            "SELECT c.*, cl.name AS client_name, cl.code AS client_code,
                    u.name AS owner_name, u.email AS owner_email,
                    (SELECT oh.assigned_at FROM case_ownership_history oh
                     WHERE oh.case_id = c.id AND oh.released_at IS NULL
                     ORDER BY oh.id DESC LIMIT 1) AS assigned_at
             FROM cases c
             JOIN clients cl ON cl.id = c.client_id
             LEFT JOIN users u ON u.id = c.current_owner_id
             WHERE {$scope['whereSql']}
             ORDER BY {$sortCol} {$sortDir}, c.id DESC
             LIMIT ? OFFSET ?"
        );
        $stmt->execute(array_merge($scope['params'], [$pageSize, $offset]));
        $rows = array_map([self::class, 'mapCaseRow'], $stmt->fetchAll());

        $authIds = Security::getAuthorizedClientIds($pdo, $user);
        $buckets = [];
        $cities = [];
        if (count($authIds) > 0) {
            $scopeIds = isset($_GET['clientId']) && $_GET['clientId'] !== '' ? [(int) $_GET['clientId']] : $authIds;
            $ph = Database::placeholders($scopeIds);
            $ownerClause = $user['role_code'] === 'EMPLOYEE' ? 'AND current_owner_id = ?' : '';
            $fp = array_merge([(int) $user['organization_id']], $scopeIds);
            if ($user['role_code'] === 'EMPLOYEE') {
                $fp[] = (int) $user['id'];
            }
            $bStmt = $pdo->prepare("SELECT DISTINCT bucket FROM cases WHERE organization_id = ? AND client_id IN ({$ph}) {$ownerClause} AND bucket IS NOT NULL AND bucket != '' ORDER BY bucket ASC");
            $bStmt->execute($fp);
            $buckets = array_column($bStmt->fetchAll(), 'bucket');

            $cStmt = $pdo->prepare("SELECT DISTINCT city FROM cases WHERE organization_id = ? AND client_id IN ({$ph}) {$ownerClause} AND city IS NOT NULL AND city != '' ORDER BY city ASC");
            $cStmt->execute($fp);
            $cities = array_column($cStmt->fetchAll(), 'city');
        }

        Response::json([
            'rows' => $rows,
            'total' => (int) ($cntRow['cnt'] ?? 0),
            'totalPosPaise' => Money::decimalToPaise($cntRow['total_pos'] ?? '0.00'),
            'page' => $page,
            'pageSize' => $pageSize,
            'facets' => ['buckets' => $buckets, 'cities' => $cities],
        ]);
    }

    public static function exportCsv(PDO $pdo, array $user): never
    {
        $scope = self::buildCaseWhere($pdo, $user);
        if ($scope['forbidden']) {
            Response::error('Forbidden: unauthorized client scope.', 403);
        }
        $stmt = $pdo->prepare(
            "SELECT cl.name AS client_name, c.agreement_id, c.customer_name, c.mobile_number, c.city, c.bucket,
                    c.emi_amount, c.principal_outstanding, c.approximate_foreclosure_amount,
                    COALESCE(u.name, 'Unassigned') AS owner_name, c.case_status, c.settlement_status, c.case_age_days, c.last_feedback
             FROM cases c
             JOIN clients cl ON cl.id = c.client_id
             LEFT JOIN users u ON u.id = c.current_owner_id
             WHERE {$scope['whereSql']}
             ORDER BY c.id DESC LIMIT 10000"
        );
        $stmt->execute($scope['params']);
        $rows = $stmt->fetchAll();

        $lines = ['Client,Agreement ID,Customer Name,Mobile Number,City,Bucket,EMI (INR),POS (INR),Foreclosure (INR),Current Owner,Case Status,Settlement Status,Case Age (Days),Latest Feedback'];
        foreach ($rows as $r) {
            $lines[] = implode(',', array_map([Security::class, 'sanitizeCsvCell'], [
                $r['client_name'],
                $r['agreement_id'],
                $r['customer_name'],
                $r['mobile_number'],
                $r['city'],
                $r['bucket'],
                $r['emi_amount'],
                $r['principal_outstanding'],
                $r['approximate_foreclosure_amount'],
                $r['owner_name'],
                $r['case_status'],
                $r['settlement_status'],
                $r['case_age_days'],
                $r['last_feedback'],
            ]));
        }

        $pdo->prepare('INSERT INTO export_logs (organization_id, client_id, user_id, export_type, filters_json, row_count, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
            ->execute([$user['organization_id'], isset($_GET['clientId']) && $_GET['clientId'] !== '' ? (int) $_GET['clientId'] : null, $user['id'], 'CASES_CSV', json_encode($_GET), count($rows), Time::nowUtcDb()]);
        Audit::record($pdo, $user['organization_id'], null, $user['id'], $user['role_code'], 'CASES_EXPORTED_CSV', 'case_export', null, null, ['rowCount' => count($rows)]);
        Response::csv('mahavtaar_cases_export.csv', $lines);
    }

    public static function getCaseDetail(PDO $pdo, array $user, int $caseId): never
    {
        $stmt = $pdo->prepare(
            'SELECT c.*, cl.name AS client_name, cl.code AS client_code, u.name AS owner_name, u.email AS owner_email
             FROM cases c JOIN clients cl ON cl.id = c.client_id LEFT JOIN users u ON u.id = c.current_owner_id
             WHERE c.id = ? AND c.organization_id = ?'
        );
        $stmt->execute([$caseId, $user['organization_id']]);
        $caseRow = $stmt->fetch();
        if (!$caseRow) {
            Response::error('Case not found.', 404);
        }
        if (!Security::userCanAccessClient($pdo, $user, (int) $caseRow['client_id'])) {
            Response::error('Forbidden: unauthorized client access.', 403);
        }
        if ($user['role_code'] === 'EMPLOYEE' && (int) $caseRow['current_owner_id'] !== (int) $user['id']) {
            Response::error('Forbidden: you can only inspect cases actively assigned to you.', 403);
        }

        $fetch = static function (string $sql, array $p) use ($pdo): array {
            $s = $pdo->prepare($sql);
            $s->execute($p);
            return $s->fetchAll();
        };

        $ownershipHistory = $fetch(
            'SELECT oh.*, owner.name AS owner_name, owner.email AS owner_email, assigner.name AS assigned_by_name
             FROM case_ownership_history oh JOIN users owner ON owner.id = oh.owner_id LEFT JOIN users assigner ON assigner.id = oh.assigned_by
             WHERE oh.case_id = ? ORDER BY oh.assigned_at DESC, oh.id DESC',
            [$caseId]
        );
        foreach ($ownershipHistory as &$o) {
            $o['assigned_at'] = Time::dbToIso((string) $o['assigned_at']);
            $o['released_at'] = Time::dbToIso($o['released_at'] ?? null);
        }

        $payments = $fetch(
            'SELECT pt.id, pt.source_reference, pt.amount, pt.payment_type, pt.actual_payment_at, pt.decision, pt.attribution_status, owner.name AS attributed_owner_name
             FROM payment_transactions pt LEFT JOIN users owner ON owner.id = pt.attributed_owner_id
             WHERE pt.case_id = ? ORDER BY pt.actual_payment_at DESC, pt.id DESC',
            [$caseId]
        );
        foreach ($payments as &$pt) {
            $pt['amount_paise'] = Money::decimalToPaise($pt['amount']);
            unset($pt['amount']);
            $pt['actual_payment_at'] = Time::dbToIso((string) $pt['actual_payment_at']);
        }

        $notesSql = $user['role_code'] === 'MANAGEMENT'
            ? 'SELECT cn.*, u.name AS user_name, u.role_code AS user_role FROM case_notes cn JOIN users u ON u.id = cn.user_id WHERE cn.case_id = ? ORDER BY cn.created_at DESC, cn.id DESC'
            : 'SELECT cn.*, u.name AS user_name, u.role_code AS user_role FROM case_notes cn JOIN users u ON u.id = cn.user_id WHERE cn.case_id = ? AND (cn.is_internal = 0 OR cn.user_id = ?) ORDER BY cn.created_at DESC, cn.id DESC';
        $notes = $fetch($notesSql, $user['role_code'] === 'MANAGEMENT' ? [$caseId] : [$caseId, $user['id']]);

        $documents = $fetch(
            'SELECT cd.id, cd.case_id, cd.document_name, cd.document_type, cd.uploaded_by, cd.created_at, u.name AS uploaded_by_name
             FROM case_documents cd JOIN users u ON u.id = cd.uploaded_by WHERE cd.case_id = ? ORDER BY cd.created_at DESC, cd.id DESC',
            [$caseId]
        );

        Response::json([
            'caseRecord' => self::mapCaseRow($caseRow),
            'ownershipHistory' => $ownershipHistory,
            'attributesHistory' => $fetch('SELECT ah.*, u.name AS changed_by_name FROM case_attributes_history ah LEFT JOIN users u ON u.id = ah.changed_by WHERE ah.case_id = ? ORDER BY ah.effective_from DESC, ah.id DESC', [$caseId]),
            'statusHistory' => $fetch('SELECT sh.*, u.name AS changed_by_name FROM case_status_history sh LEFT JOIN users u ON u.id = sh.changed_by WHERE sh.case_id = ? ORDER BY sh.created_at DESC, sh.id DESC', [$caseId]),
            'feedback' => $fetch('SELECT cf.*, u.name AS user_name, u.role_code AS user_role FROM case_feedback cf JOIN users u ON u.id = cf.user_id WHERE cf.case_id = ? ORDER BY cf.created_at DESC, cf.id DESC', [$caseId]),
            'paymentHistory' => $payments,
            'notes' => $notes,
            'documents' => $documents,
            'settlementEvents' => $fetch('SELECT cse.*, u.name AS actor_name FROM case_settlement_events cse LEFT JOIN users u ON u.id = cse.actor_id WHERE cse.case_id = ? ORDER BY cse.created_at DESC, cse.id DESC', [$caseId]),
        ]);
    }

    public static function addFeedback(PDO $pdo, array $user, int $caseId): never
    {
        $stmt = $pdo->prepare('SELECT * FROM cases WHERE id = ? AND organization_id = ?');
        $stmt->execute([$caseId, $user['organization_id']]);
        $c = $stmt->fetch();
        if (!$c) {
            Response::error('Case not found.', 404);
        }
        if (!Security::userCanAccessClient($pdo, $user, (int) $c['client_id'])) {
            Response::error('Forbidden: unauthorized client access.', 403);
        }
        if ($user['role_code'] === 'EMPLOYEE' && (int) $c['current_owner_id'] !== (int) $user['id']) {
            Response::error('Forbidden: only the current assigned executive can record feedback.', 403);
        }

        $body = Response::jsonBody();
        $remarks = trim((string) ($body['remarks'] ?? ''));
        if ($remarks === '') {
            Response::error('Feedback remarks are required.', 400);
        }
        $type = trim((string) ($body['feedback_type'] ?? 'Call Follow-Up'));
        $contactStatus = isset($body['contact_status']) && trim((string) $body['contact_status']) !== '' ? trim((string) $body['contact_status']) : null;
        $nextFollow = Time::isoToDb($body['next_follow_up_at'] ?? null);
        $nowDb = Time::nowUtcDb();

        Database::transaction(function (PDO $db) use ($user, $c, $caseId, $type, $contactStatus, $remarks, $nextFollow, $nowDb) {
            $db->prepare('INSERT INTO case_feedback (organization_id, client_id, case_id, user_id, feedback_type, contact_status, remarks, next_follow_up_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
                ->execute([$user['organization_id'], (int) $c['client_id'], $caseId, $user['id'], $type, $contactStatus, $remarks, $nextFollow, $nowDb]);
            $db->prepare('UPDATE cases SET last_feedback = ?, last_contact_at = ?, updated_at = ? WHERE id = ?')
                ->execute([$remarks, $nowDb, $nowDb, $caseId]);
            Audit::record($db, $user['organization_id'], (int) $c['client_id'], $user['id'], $user['role_code'], 'CASE_FEEDBACK_RECORDED', 'case', $caseId, null, ['feedbackType' => $type, 'contactStatus' => $contactStatus, 'remarks' => $remarks]);
        });

        Response::json(['ok' => true], 201);
    }

    public static function addNote(PDO $pdo, array $user, int $caseId): never
    {
        $stmt = $pdo->prepare('SELECT * FROM cases WHERE id = ? AND organization_id = ?');
        $stmt->execute([$caseId, $user['organization_id']]);
        $c = $stmt->fetch();
        if (!$c) {
            Response::error('Case not found.', 404);
        }
        if (!Security::userCanAccessClient($pdo, $user, (int) $c['client_id'])) {
            Response::error('Forbidden: unauthorized client access.', 403);
        }
        if ($user['role_code'] === 'EMPLOYEE' && (int) $c['current_owner_id'] !== (int) $user['id']) {
            Response::error('Forbidden: only the assigned executive can add notes to this case.', 403);
        }
        $body = Response::jsonBody();
        $noteText = trim((string) ($body['note_text'] ?? ''));
        if ($noteText === '') {
            Response::error('Note text is required.', 400);
        }
        $isInternal = $user['role_code'] === 'MANAGEMENT' ? (($body['is_internal'] ?? true) === false ? 0 : 1) : 0;
        $pdo->prepare('INSERT INTO case_notes (organization_id, client_id, case_id, user_id, note_text, is_internal, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
            ->execute([$user['organization_id'], (int) $c['client_id'], $caseId, $user['id'], $noteText, $isInternal, Time::nowUtcDb()]);
        $id = (int) $pdo->lastInsertId();
        Audit::record($pdo, $user['organization_id'], (int) $c['client_id'], $user['id'], $user['role_code'], 'CASE_NOTE_ADDED', 'case_note', $id, null, ['caseId' => $caseId, 'isInternal' => (bool) $isInternal]);
        Response::json(['ok' => true, 'id' => $id], 201);
    }

    public static function uploadDocument(PDO $pdo, array $user, int $caseId): never
    {
        $stmt = $pdo->prepare('SELECT * FROM cases WHERE id = ? AND organization_id = ?');
        $stmt->execute([$caseId, $user['organization_id']]);
        $c = $stmt->fetch();
        if (!$c) {
            Response::error('Case not found.', 404);
        }
        if (!Security::userCanAccessClient($pdo, $user, (int) $c['client_id'])) {
            Response::error('Forbidden.', 403);
        }
        if ($user['role_code'] === 'EMPLOYEE' && (int) $c['current_owner_id'] !== (int) $user['id']) {
            Response::error('Forbidden.', 403);
        }
        if (empty($_FILES['file']) || ($_FILES['file']['error'] ?? UPLOAD_ERR_NO_FILE) !== UPLOAD_ERR_OK) {
            Response::error('Please select a document file to upload.', 400);
        }
        $bytes = file_get_contents($_FILES['file']['tmp_name']);
        if ($bytes === false || strlen($bytes) > 10 * 1024 * 1024) {
            Response::error('Document exceeds 10 MB limit or unreadable.', 400);
        }
        $origName = (string) $_FILES['file']['name'];
        $check = Security::validateDocumentContent($bytes, $origName);
        if (!$check['valid']) {
            Response::error((string) $check['error'], 400);
        }

        $ext = (string) $check['ext'];
        $safeBase = preg_replace('/[^\w.\- ]+/', '_', basename($origName)) ?: "document.{$ext}";
        $docName = trim((string) ($_POST['document_name'] ?? $safeBase)) ?: $safeBase;
        $docType = trim((string) ($_POST['document_type'] ?? 'Supporting Document')) ?: 'Supporting Document';
        $relPath = 'cases/' . $caseId . '/' . bin2hex(random_bytes(16)) . '.' . $ext;
        $absTarget = Security::resolveSafeStoragePath(Config::uploadStorageDir(), $relPath);
        $dir = dirname($absTarget);
        if (!is_dir($dir)) {
            mkdir($dir, 0750, true);
        }
        file_put_contents($absTarget, $bytes);

        $nowDb = Time::nowUtcDb();
        $pdo->prepare('INSERT INTO case_documents (organization_id, client_id, case_id, document_name, document_type, storage_path, uploaded_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
            ->execute([$user['organization_id'], (int) $c['client_id'], $caseId, $docName, $docType, $relPath, $user['id'], $nowDb]);
        $docId = (int) $pdo->lastInsertId();
        Audit::record($pdo, $user['organization_id'], (int) $c['client_id'], $user['id'], $user['role_code'], 'CASE_DOCUMENT_UPLOADED', 'case_document', $docId, null, ['caseId' => $caseId, 'documentName' => $docName, 'documentType' => $docType]);

        Response::json([
            'ok' => true,
            'document' => [
                'id' => $docId,
                'case_id' => $caseId,
                'document_name' => $docName,
                'document_type' => $docType,
                'uploaded_by' => $user['id'],
                'uploaded_by_name' => $user['name'],
                'created_at' => Time::dbToIso($nowDb),
            ],
        ], 201);
    }

    public static function downloadDocument(PDO $pdo, array $user, int $caseId, int $docId): never
    {
        $stmt = $pdo->prepare('SELECT cd.*, c.current_owner_id FROM case_documents cd JOIN cases c ON c.id = cd.case_id WHERE cd.id = ? AND cd.case_id = ? AND cd.organization_id = ?');
        $stmt->execute([$docId, $caseId, $user['organization_id']]);
        $doc = $stmt->fetch();
        if (!$doc) {
            Response::error('Document not found.', 404);
        }
        if (!Security::userCanAccessClient($pdo, $user, (int) $doc['client_id'])) {
            Response::error('Forbidden.', 403);
        }
        if ($user['role_code'] === 'EMPLOYEE' && (int) $doc['current_owner_id'] !== (int) $user['id']) {
            Response::error('Forbidden.', 403);
        }
        $absPath = Security::resolveSafeStoragePath(Config::uploadStorageDir(), (string) $doc['storage_path']);
        if (!is_file($absPath)) {
            Response::error('Stored document file no longer exists on server.', 404);
        }
        $safeDownload = substr((string) preg_replace('/["\r\n\\\\]/', '_', (string) $doc['document_name']), 0, 180);
        header('X-Content-Type-Options: nosniff');
        header('Content-Type: application/octet-stream');
        header('Content-Disposition: attachment; filename="' . $safeDownload . '"');
        header('Content-Length: ' . (string) filesize($absPath));
        readfile($absPath);
        exit;
    }

    public static function deleteDocument(PDO $pdo, array $user, int $caseId, int $docId): never
    {
        Security::requireManagement($user);
        $stmt = $pdo->prepare('SELECT * FROM case_documents WHERE id = ? AND case_id = ? AND organization_id = ?');
        $stmt->execute([$docId, $caseId, $user['organization_id']]);
        $doc = $stmt->fetch();
        if (!$doc) {
            Response::error('Document not found.', 404);
        }
        try {
            $abs = Security::resolveSafeStoragePath(Config::uploadStorageDir(), (string) $doc['storage_path']);
            if (is_file($abs)) {
                @unlink($abs);
            }
        } catch (Throwable) {
        }
        $pdo->prepare('DELETE FROM case_documents WHERE id = ?')->execute([$docId]);
        Audit::record($pdo, $user['organization_id'], (int) $doc['client_id'], $user['id'], $user['role_code'], 'CASE_DOCUMENT_DELETED', 'case_document', $docId);
        Response::json(['ok' => true]);
    }

    public static function toggleRestriction(PDO $pdo, array $user, int $caseId): never
    {
        Security::requireManagement($user);
        $body = Response::jsonBody();
        $action = strtoupper(trim((string) ($body['action'] ?? '')));
        $reason = trim((string) ($body['reason'] ?? ''));
        if (!in_array($action, ['RESTRICT', 'CLEAR'], true) || $reason === '') {
            Response::error('action (RESTRICT|CLEAR) and mandatory reason are required.', 400);
        }

        $res = Database::transaction(function (PDO $db) use ($user, $caseId, $action, $reason) {
            $stmt = $db->prepare('SELECT * FROM cases WHERE id = ? AND organization_id = ? FOR UPDATE');
            $stmt->execute([$caseId, $user['organization_id']]);
            $c = $stmt->fetch();
            if (!$c) {
                throw new RuntimeException('Case not found.');
            }
            if ($c['settlement_status'] === 'FULLY_SETTLED' || in_array($c['case_status'], ['Closed Settled', 'Rollback Assigned', 'Rollback Closed'], true)) {
                throw new RuntimeException("Cannot alter restriction state for settled/rollback case ({$c['case_status']}).");
            }
            $oldStatus = (string) $c['case_status'];
            if ($action === 'RESTRICT') {
                $nextStatus = 'Restricted / Under Review';
                $nextLocked = 1;
            } else {
                if ($c['current_owner_id'] !== null) {
                    $pr = $db->prepare("SELECT id FROM case_release_requests WHERE case_id = ? AND status = 'PENDING'");
                    $pr->execute([$caseId]);
                    $nextStatus = $pr->fetch() ? 'Release Requested' : 'Active';
                } else {
                    $prev = $db->prepare("SELECT new_status FROM case_status_history WHERE case_id = ? AND new_status != 'Restricted / Under Review' ORDER BY id DESC LIMIT 1");
                    $prev->execute([$caseId]);
                    $pv = $prev->fetchColumn();
                    $nextStatus = $pv === 'Ready to Assign' ? 'Ready to Assign' : 'Unassigned';
                }
                $nextLocked = 0;
            }

            $nowDb = Time::nowUtcDb();
            $db->prepare('UPDATE cases SET case_status = ?, is_locked = ?, version = version + 1, updated_at = ? WHERE id = ?')
                ->execute([$nextStatus, $nextLocked, $nowDb, $caseId]);
            $db->prepare('INSERT INTO case_status_history (organization_id, client_id, case_id, old_status, new_status, changed_by, reason, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
                ->execute([$user['organization_id'], (int) $c['client_id'], $caseId, $oldStatus, $nextStatus, $user['id'], ($action === 'RESTRICT' ? 'Restricted / Under Review: ' : 'Restriction cleared: ') . $reason, $nowDb]);
            Audit::record($db, $user['organization_id'], (int) $c['client_id'], $user['id'], $user['role_code'], $action === 'RESTRICT' ? 'CASE_RESTRICTED' : 'CASE_RESTRICTION_CLEARED', 'case', $caseId, ['case_status' => $oldStatus], ['case_status' => $nextStatus, 'reason' => $reason]);
            return ['nextStatus' => $nextStatus, 'isLocked' => (bool) $nextLocked];
        });

        Response::json(array_merge(['ok' => true], $res));
    }

    public static function updateAttributes(PDO $pdo, array $user, int $caseId): never
    {
        Security::requireManagement($user);
        $body = Response::jsonBody();
        $res = Database::transaction(function (PDO $db) use ($user, $caseId, $body) {
            $stmt = $db->prepare('SELECT * FROM cases WHERE id = ? AND organization_id = ? FOR UPDATE');
            $stmt->execute([$caseId, $user['organization_id']]);
            $c = $stmt->fetch();
            if (!$c) {
                throw new RuntimeException('Case not found.');
            }
            $customerName = array_key_exists('customer_name', $body) ? trim((string) $body['customer_name']) : (string) $c['customer_name'];
            if ($customerName === '') {
                throw new RuntimeException('Customer name cannot be blank.');
            }
            $mobile = array_key_exists('mobile_number', $body) ? (trim((string) ($body['mobile_number'] ?? '')) ?: null) : $c['mobile_number'];
            $city = array_key_exists('city', $body) ? (trim((string) ($body['city'] ?? '')) ?: null) : $c['city'];
            $bucket = array_key_exists('bucket', $body) ? (trim((string) ($body['bucket'] ?? '')) ?: null) : $c['bucket'];

            $emiPaise = array_key_exists('emi_amount', $body) ? Money::requirePaise($body['emi_amount'], 'emi_amount') : Money::decimalToPaise($c['emi_amount']);
            $posPaise = array_key_exists('principal_outstanding', $body) ? Money::requirePaise($body['principal_outstanding'], 'principal_outstanding') : Money::decimalToPaise($c['principal_outstanding']);
            $fcPaise = array_key_exists('approximate_foreclosure_amount', $body) ? Money::requirePaise($body['approximate_foreclosure_amount'], 'approximate_foreclosure_amount') : Money::decimalToPaise($c['approximate_foreclosure_amount']);
            $ageDays = array_key_exists('case_age_days', $body) ? max(0, (int) round((float) $body['case_age_days'])) : (int) $c['case_age_days'];
            $reason = trim((string) ($body['reason'] ?? 'Controlled attribute correction'));
            $nowDb = Time::nowUtcDb();

            $diffs = array_filter([
                ['customer_name', $c['customer_name'], $customerName],
                ['mobile_number', $c['mobile_number'], $mobile],
                ['city', $c['city'], $city],
                ['bucket', $c['bucket'], $bucket],
                ['emi_amount_paise', (string) Money::decimalToPaise($c['emi_amount']), (string) $emiPaise],
                ['principal_outstanding_paise', (string) Money::decimalToPaise($c['principal_outstanding']), (string) $posPaise],
                ['approximate_foreclosure_amount_paise', (string) Money::decimalToPaise($c['approximate_foreclosure_amount']), (string) $fcPaise],
                ['case_age_days', (string) $c['case_age_days'], (string) $ageDays],
            ], static fn($d) => ($d[1] ?? '') !== ($d[2] ?? ''));

            $insHist = $db->prepare('INSERT INTO case_attributes_history (organization_id, client_id, case_id, attribute_name, old_value, new_value, effective_from, changed_by, import_batch_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, ?)');
            foreach ($diffs as $d) {
                $insHist->execute([$user['organization_id'], (int) $c['client_id'], $caseId, $d[0], $d[1], $d[2], $nowDb, $user['id'], $nowDb]);
            }

            $db->prepare('UPDATE cases SET customer_name = ?, mobile_number = ?, city = ?, bucket = ?, emi_amount = ?, principal_outstanding = ?, approximate_foreclosure_amount = ?, case_age_days = ?, version = version + 1, updated_at = ? WHERE id = ?')
                ->execute([$customerName, $mobile, $city, $bucket, Money::paiseToDecimalString($emiPaise), Money::paiseToDecimalString($posPaise), Money::paiseToDecimalString($fcPaise), $ageDays, $nowDb, $caseId]);

            Audit::record($db, $user['organization_id'], (int) $c['client_id'], $user['id'], $user['role_code'], 'CASE_ATTRIBUTES_CORRECTED', 'case', $caseId, ['reason' => $reason], ['diffsCount' => count($diffs)]);
            return ['changedCount' => count($diffs)];
        });
        Response::json(array_merge(['ok' => true], $res));
    }

    public static function getOwnership(PDO $pdo, array $user, int $caseId): never
    {
        $stmt = $pdo->prepare('SELECT id, client_id, agreement_id, current_owner_id FROM cases WHERE id = ? AND organization_id = ?');
        $stmt->execute([$caseId, $user['organization_id']]);
        $c = $stmt->fetch();
        if (!$c) {
            Response::error('Case not found.', 404);
        }
        if (!Security::userCanAccessClient($pdo, $user, (int) $c['client_id'])) {
            Response::error('Forbidden.', 403);
        }
        if ($user['role_code'] === 'EMPLOYEE' && (int) $c['current_owner_id'] !== (int) $user['id']) {
            Response::error('Forbidden: you can only view ownership history for your own active cases.', 403);
        }
        $hStmt = $pdo->prepare('SELECT oh.*, owner.name AS owner_name, owner.email AS owner_email, assigner.name AS assigned_by_name FROM case_ownership_history oh JOIN users owner ON owner.id = oh.owner_id LEFT JOIN users assigner ON assigner.id = oh.assigned_by WHERE oh.case_id = ? ORDER BY oh.assigned_at DESC, oh.id DESC');
        $hStmt->execute([$caseId]);
        $hist = $hStmt->fetchAll();
        foreach ($hist as &$h) {
            $h['assigned_at'] = Time::dbToIso((string) $h['assigned_at']);
            $h['released_at'] = Time::dbToIso($h['released_at'] ?? null);
        }
        Response::json(['caseId' => $caseId, 'agreementId' => $c['agreement_id'], 'ownershipHistory' => $hist]);
    }

    public static function listSavedFilters(PDO $pdo, array $user): never
    {
        $scope = strtoupper((string) ($_GET['scope'] ?? 'CASES'));
        $stmt = $pdo->prepare('SELECT id, client_id, scope, name, filters_json, created_at, updated_at FROM saved_filters WHERE organization_id = ? AND user_id = ? AND scope = ? ORDER BY updated_at DESC, id DESC');
        $stmt->execute([$user['organization_id'], $user['id'], $scope]);
        $filters = array_map(static fn($r) => [
            'id' => (int) $r['id'],
            'client_id' => $r['client_id'] ? (int) $r['client_id'] : null,
            'scope' => (string) $r['scope'],
            'name' => (string) $r['name'],
            'filters' => json_decode((string) ($r['filters_json'] ?: '{}'), true),
            'created_at' => Time::dbToIso((string) $r['created_at']),
            'updated_at' => Time::dbToIso((string) $r['updated_at']),
        ], $stmt->fetchAll());
        Response::json(['filters' => $filters]);
    }

    public static function saveFilter(PDO $pdo, array $user): never
    {
        $body = Response::jsonBody();
        $name = trim((string) ($body['name'] ?? ''));
        $scope = strtoupper(trim((string) ($body['scope'] ?? 'CASES')));
        if ($name === '' || !in_array($scope, ['CASES', 'ALLOCATION'], true)) {
            Response::error('Valid filter preset name and scope (CASES|ALLOCATION) are required.', 400);
        }
        $filters = is_array($body['filters'] ?? null) ? $body['filters'] : [];
        unset($filters['caseIds'], $filters['excludeCaseIds']);
        $nowDb = Time::nowUtcDb();
        $clientId = !empty($body['clientId']) ? (int) $body['clientId'] : null;
        $pdo->prepare('INSERT INTO saved_filters (organization_id, user_id, client_id, scope, name, filters_json, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
            ->execute([$user['organization_id'], $user['id'], $clientId, $scope, $name, json_encode($filters), $nowDb, $nowDb]);
        $id = (int) $pdo->lastInsertId();
        Response::json(['filter' => ['id' => $id, 'client_id' => $clientId, 'scope' => $scope, 'name' => $name, 'filters' => $filters, 'created_at' => Time::dbToIso($nowDb), 'updated_at' => Time::dbToIso($nowDb)]], 201);
    }

    public static function deleteSavedFilter(PDO $pdo, array $user, int $filterId): never
    {
        $stmt = $pdo->prepare('DELETE FROM saved_filters WHERE id = ? AND organization_id = ? AND user_id = ?');
        $stmt->execute([$filterId, $user['organization_id'], $user['id']]);
        if ($stmt->rowCount() === 0) {
            Response::error('Saved filter not found.', 404);
        }
        Response::json(['ok' => true]);
    }
}
