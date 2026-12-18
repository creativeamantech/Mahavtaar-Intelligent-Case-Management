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
use App\Services\PaymentAttributionService;
use App\Services\SettlementService;
use PDO;
use RuntimeException;

final class PaymentsController
{
    private const FIELD_ALIASES = [
        'agreement_id' => ['agreement id', 'agreement_id', 'agreement no', 'loan no', 'account no', 'lan'],
        'source_reference' => ['source reference', 'source_reference', 'source ref', 'reference', 'txn id', 'utr', 'receipt no', 'transaction id'],
        'amount' => ['amount', 'amt', 'payment amount', 'collection amount', 'paid amount'],
        'payment_type' => ['payment type', 'payment_type', 'type', 'mode', 'category'],
        'actual_date' => ['actual payment date', 'payment date', 'date', 'txn date'],
        'actual_time' => ['actual payment time', 'payment time', 'time', 'txn time'],
        'combined_datetime' => ['actual payment timestamp', 'payment timestamp', 'date time', 'datetime'],
    ];

    public static function templateCsv(): never
    {
        Response::csv('payment_upload_template.csv', [
            'Agreement ID,Source Reference,Amount,Payment Type,Actual Payment Date,Actual Payment Time',
            'AGR187329800,TXN-DAC-9001,12500.00,DAC,2026-12-10,14:30:00',
            'AGR187329801,TXN-ECS-9002,8400.00,ECS,2026-12-11,09:15:00',
            'AGR187329802,TXN-SPL-9003,25000.00,SPECIAL,2026-12-12,16:45:00',
        ]);
    }

    public static function listTransactions(PDO $pdo, array $user): never
    {
        $authIds = Security::getAuthorizedClientIds($pdo, $user);
        if (count($authIds) === 0) {
            Response::json([
                'transactions' => [],
                'totals' => [
                    'dacPaidPaise' => 0,
                    'ecsPaidPaise' => 0,
                    'specialPaidPaise' => 0,
                    'pendingReviewCount' => 0,
                    'unpaidCount' => 0,
                    'reversedCount' => 0,
                    'exceptionCount' => 0,
                    'discrepancyCount' => 0,
                ],
                'batches' => [],
                'discrepancyCases' => [],
            ]);
        }

        $clientId = !empty($_GET['clientId']) ? (int) $_GET['clientId'] : null;
        if ($clientId !== null && !Security::userCanAccessClient($pdo, $user, $clientId)) {
            Response::error('Forbidden: unauthorized client scope.', 403);
        }
        $scopeClients = $clientId !== null ? [$clientId] : $authIds;
        $ph = Database::placeholders($scopeClients);
        $orgId = (int) $user['organization_id'];

        $where = ['pt.organization_id = ?', "pt.client_id IN ({$ph})"];
        $params = array_merge([$orgId], $scopeClients);

        if ($user['role_code'] === 'EMPLOYEE') {
            $where[] = 'pt.attributed_owner_id = ?';
            $params[] = (int) $user['id'];
        }

        $paymentType = trim((string) ($_GET['paymentType'] ?? ''));
        if ($paymentType !== '') {
            $where[] = 'pt.payment_type = ?';
            $params[] = $paymentType;
        }
        $decision = trim((string) ($_GET['decision'] ?? ''));
        if ($decision !== '') {
            $where[] = 'pt.decision = ?';
            $params[] = $decision;
        }
        $attrStatus = trim((string) ($_GET['attributionStatus'] ?? ''));
        if ($attrStatus !== '') {
            $where[] = 'pt.attribution_status = ?';
            $params[] = $attrStatus;
        }
        $search = trim((string) ($_GET['search'] ?? ''));
        if ($search !== '') {
            $where[] = '(pt.agreement_id LIKE ? OR pt.source_reference LIKE ? OR c.customer_name LIKE ?)';
            $q = "%{$search}%";
            $params[] = $q;
            $params[] = $q;
            $params[] = $q;
        }

        $txStmt = $pdo->prepare(
            "SELECT pt.*, cl.name AS client_name, c.customer_name, c.city, c.bucket,
                    c.principal_outstanding, c.case_status, c.settlement_status,
                    owner.name AS attributed_owner_name,
                    dm.name AS decision_maker_name
             FROM payment_transactions pt
             JOIN clients cl ON cl.id = pt.client_id
             JOIN cases c ON c.id = pt.case_id
             LEFT JOIN users owner ON owner.id = pt.attributed_owner_id
             LEFT JOIN users dm ON dm.id = pt.decision_maker_id
             WHERE " . implode(' AND ', $where) . '
             ORDER BY pt.actual_payment_at DESC, pt.id DESC
             LIMIT 300'
        );
        $txStmt->execute($params);
        $transactions = array_map(static function (array $r): array {
            $r['id'] = (int) $r['id'];
            $r['organization_id'] = (int) $r['organization_id'];
            $r['client_id'] = (int) $r['client_id'];
            $r['case_id'] = (int) $r['case_id'];
            $r['amount_paise'] = Money::decimalToPaise($r['amount']);
            $r['principal_outstanding_paise'] = Money::decimalToPaise($r['principal_outstanding']);
            unset($r['amount'], $r['principal_outstanding']);
            $r['actual_payment_at'] = Time::dbToIso((string) $r['actual_payment_at']);
            $r['decision_at'] = Time::dbToIso($r['decision_at'] ?? null);
            $r['created_at'] = Time::dbToIso((string) $r['created_at']);
            return $r;
        }, $txStmt->fetchAll());

        $aggWhere = ['organization_id = ?', "client_id IN ({$ph})"];
        $aggParams = array_merge([$orgId], $scopeClients);
        if ($user['role_code'] === 'EMPLOYEE') {
            $aggWhere[] = 'attributed_owner_id = ?';
            $aggParams[] = (int) $user['id'];
        }
        $aggStmt = $pdo->prepare(
            "SELECT
                COALESCE(SUM(CASE WHEN decision = 'PAID' AND payment_type = 'DAC' THEN amount ELSE 0 END), 0) AS dacPaidDec,
                COALESCE(SUM(CASE WHEN decision = 'PAID' AND payment_type = 'ECS' THEN amount ELSE 0 END), 0) AS ecsPaidDec,
                COALESCE(SUM(CASE WHEN decision = 'PAID' AND payment_type = 'SPECIAL' THEN amount ELSE 0 END), 0) AS specialPaidDec,
                SUM(CASE WHEN decision = 'PENDING_REVIEW' THEN 1 ELSE 0 END) AS pendingReviewCount,
                SUM(CASE WHEN decision = 'UNPAID' THEN 1 ELSE 0 END) AS unpaidCount,
                SUM(CASE WHEN decision = 'REVERSED' THEN 1 ELSE 0 END) AS reversedCount,
                SUM(CASE WHEN attribution_status != 'ATTRIBUTED' THEN 1 ELSE 0 END) AS exceptionCount
             FROM payment_transactions
             WHERE " . implode(' AND ', $aggWhere)
        );
        $aggStmt->execute($aggParams);
        $agg = $aggStmt->fetch() ?: [];

        $discrepancyCases = [];
        $batches = [];
        if ($user['role_code'] === 'MANAGEMENT') {
            $dStmt = $pdo->prepare(
                "SELECT c.id, c.agreement_id, c.customer_name, c.client_id, cl.name AS client_name,
                        c.principal_outstanding, c.case_status, c.settlement_status,
                        COALESCE((SELECT SUM(pt.amount) FROM payment_transactions pt WHERE pt.case_id = c.id AND pt.decision = 'PAID'), 0) AS net_paid_dec
                 FROM cases c
                 JOIN clients cl ON cl.id = c.client_id
                 WHERE c.organization_id = ? AND c.client_id IN ({$ph}) AND c.settlement_discrepancy_flag = 1
                 ORDER BY c.updated_at DESC"
            );
            $dStmt->execute(array_merge([$orgId], $scopeClients));
            foreach ($dStmt->fetchAll() as $dc) {
                $dc['id'] = (int) $dc['id'];
                $dc['client_id'] = (int) $dc['client_id'];
                $dc['principal_outstanding_paise'] = Money::decimalToPaise($dc['principal_outstanding']);
                $dc['net_paid_paise'] = Money::decimalToPaise($dc['net_paid_dec']);
                unset($dc['principal_outstanding'], $dc['net_paid_dec']);
                $discrepancyCases[] = $dc;
            }

            $bStmt = $pdo->prepare(
                "SELECT pb.*, cl.name AS client_name, u.name AS uploaded_by_name
                 FROM payment_upload_batches pb
                 JOIN clients cl ON cl.id = pb.client_id
                 JOIN users u ON u.id = pb.uploaded_by
                 WHERE pb.organization_id = ? AND pb.client_id IN ({$ph})
                 ORDER BY pb.id DESC LIMIT 20"
            );
            $bStmt->execute(array_merge([$orgId], $scopeClients));
            foreach ($bStmt->fetchAll() as $b) {
                $b['id'] = (int) $b['id'];
                $b['created_at'] = Time::dbToIso((string) $b['created_at']);
                $batches[] = $b;
            }
        }

        $totals = [
            'dacPaidPaise' => Money::decimalToPaise($agg['dacPaidDec'] ?? '0'),
            'ecsPaidPaise' => Money::decimalToPaise($agg['ecsPaidDec'] ?? '0'),
            'specialPaidPaise' => Money::decimalToPaise($agg['specialPaidDec'] ?? '0'),
            'pendingReviewCount' => (int) ($agg['pendingReviewCount'] ?? 0),
            'unpaidCount' => (int) ($agg['unpaidCount'] ?? 0),
            'reversedCount' => (int) ($agg['reversedCount'] ?? 0),
            'exceptionCount' => (int) ($agg['exceptionCount'] ?? 0),
            'discrepancyCount' => count($discrepancyCases),
        ];

        Response::json([
            'transactions' => $transactions,
            'totals' => $totals,
            'batches' => $batches,
            'discrepancyCases' => $discrepancyCases,
        ]);
    }

    public static function uploadLegacy(PDO $pdo, array $user, ?string $ipAddress, ?string $requestRef): never
    {
        Security::requireManagement($user);
        if (!Security::checkRateLimit('payment_upload', (string) $user['id'], 20, 60)) {
            Response::error('Too many payment uploads. Please wait one minute.', 429);
        }
        $clientId = (int) ($_POST['clientId'] ?? 0);
        if ($clientId <= 0 || !Security::userCanAccessClient($pdo, $user, $clientId)) {
            Response::error('Valid authorized clientId is required.', 400);
        }
        if (empty($_FILES['file']) || ($_FILES['file']['error'] ?? UPLOAD_ERR_NO_FILE) !== UPLOAD_ERR_OK) {
            Response::error('Upload a CSV or XLSX payment sheet.', 400);
        }

        $skipErrorsRaw = $_POST['skipErrors'] ?? '';
        $skipErrors = ($skipErrorsRaw === 'true' || $skipErrorsRaw === '1' || $skipErrorsRaw === true);
        $orgId = (int) $user['organization_id'];
        $nowDb = Time::nowUtcDb();

        $bytes = file_get_contents($_FILES['file']['tmp_name']);
        $fileName = (string) $_FILES['file']['name'];
        $parsed = SpreadsheetParser::parse((string) $bytes, $fileName);
        $rows = $parsed['rows'];

        $seenRefs = [];
        $validatedRows = [];
        $errors = [];

        $caseLookupStmt = $pdo->prepare('SELECT id, settlement_status FROM cases WHERE organization_id = ? AND client_id = ? AND agreement_id = ?');
        $dupStmt = $pdo->prepare('SELECT id FROM payment_transactions WHERE organization_id = ? AND client_id = ? AND source_reference = ?');

        foreach ($rows as $idx => $raw) {
            $rowNum = $idx + 2;
            $getCol = static function (string $pattern) use ($raw): mixed {
                foreach ($raw as $k => $v) {
                    if (preg_match($pattern, (string) $k)) {
                        return $v;
                    }
                }
                return null;
            };

            $agreementId = trim((string) ($getCol('/agreement|lan|account/i') ?? ''));
            $sourceRef = trim((string) ($getCol('/source|ref|txn|transaction|utr|receipt/i') ?? ''));
            $amountRaw = $getCol('/amount|amt|collection/i');
            $typeRaw = strtoupper(trim((string) ($getCol('/type|mode|category/i') ?? '')));
            $dateRaw = $getCol('/date/i');
            $timeRaw = $getCol('/time/i');

            $rowErrors = [];
            if ($agreementId === '') {
                $rowErrors[] = 'Missing Agreement ID';
            }
            if ($sourceRef === '') {
                $rowErrors[] = 'Missing Source Reference';
            }

            $amountPaise = Money::parseToPaise($amountRaw, false, false);
            if ($amountPaise === null || $amountPaise <= 0) {
                $rowErrors[] = 'Invalid positive amount "' . (string) ($amountRaw ?? '') . '"';
            }

            if (!in_array($typeRaw, ['DAC', 'ECS', 'SPECIAL'], true)) {
                $rowErrors[] = "Invalid Payment Type \"{$typeRaw}\" (must be DAC, ECS, or SPECIAL)";
            }

            $actualPaymentDb = Time::parsePaymentTimestampToDb($dateRaw, $timeRaw);
            if ($actualPaymentDb === null) {
                $rowErrors[] = 'Invalid or missing Actual Payment Date/Time';
            }

            $caseRow = null;
            if ($agreementId !== '') {
                $caseLookupStmt->execute([$orgId, $clientId, $agreementId]);
                $caseRow = $caseLookupStmt->fetch() ?: null;
                if (!$caseRow) {
                    $rowErrors[] = "Agreement ID \"{$agreementId}\" not found for selected client";
                }
            }

            if ($sourceRef !== '') {
                if (isset($seenRefs[$sourceRef])) {
                    $rowErrors[] = "Duplicate Source Reference \"{$sourceRef}\" inside file";
                } else {
                    $dupStmt->execute([$orgId, $clientId, $sourceRef]);
                    if ($dupStmt->fetch()) {
                        $rowErrors[] = "Duplicate Source Reference \"{$sourceRef}\"";
                    }
                }
            }

            if (count($rowErrors) > 0) {
                $errors[] = ['rowNumber' => $rowNum, 'errorMessage' => implode('; ', $rowErrors), 'raw' => $raw];
                continue;
            }

            $seenRefs[$sourceRef] = true;
            $attr = PaymentAttributionService::resolveAtTimestamp($pdo, (int) $caseRow['id'], $actualPaymentDb);
            $validatedRows[] = [
                'rowNum' => $rowNum,
                'caseId' => (int) $caseRow['id'],
                'agreementId' => $agreementId,
                'sourceRef' => $sourceRef,
                'amountPaise' => $amountPaise,
                'typeRaw' => $typeRaw,
                'actualPaymentDb' => $actualPaymentDb,
                'attr' => $attr,
            ];
        }

        if (count($errors) > 0 && !$skipErrors) {
            $failedBatchId = Database::transaction(function (PDO $db) use ($orgId, $clientId, $fileName, $user, $rows, $errors, $nowDb) {
                $db->prepare(
                    "INSERT INTO payment_upload_batches (
                        organization_id, client_id, file_name, uploaded_by, total_rows, valid_rows, error_rows, status, created_at
                    ) VALUES (?, ?, ?, ?, ?, 0, ?, 'FAILED', ?)"
                )->execute([$orgId, $clientId, $fileName, (int) $user['id'], count($rows), count($errors), $nowDb]);
                $batchId = (int) $db->lastInsertId();
                $errStmt = $db->prepare('INSERT INTO payment_import_errors (upload_batch_id, row_number, raw_row_json, error_message) VALUES (?, ?, ?, ?)');
                foreach ($errors as $e) {
                    $errStmt->execute([$batchId, $e['rowNumber'], json_encode($e['raw']), substr($e['errorMessage'], 0, 255)]);
                }
                return $batchId;
            });
            Response::error(
                'Batch rejected atomically: ' . count($errors) . ' invalid row(s) detected. Resolve errors or use the guided 3-step mapping wizard.',
                400,
                [
                    'batchId' => $failedBatchId,
                    'totalRows' => count($rows),
                    'validRows' => 0,
                    'errorRows' => count($errors),
                    'errors' => array_map(static fn($e) => ['rowNumber' => $e['rowNumber'], 'errorMessage' => $e['errorMessage']], array_slice($errors, 0, 40)),
                ]
            );
        }

        $summary = Database::transaction(function (PDO $db) use ($orgId, $clientId, $fileName, $user, $rows, $validatedRows, $errors, $nowDb, $ipAddress, $requestRef) {
            $db->prepare(
                "INSERT INTO payment_upload_batches (
                    organization_id, client_id, file_name, uploaded_by, total_rows, valid_rows, error_rows, status, created_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, 'COMMITTED', ?)"
            )->execute([$orgId, $clientId, $fileName, (int) $user['id'], count($rows), count($validatedRows), count($errors), $nowDb]);
            $batchId = (int) $db->lastInsertId();

            $errStmt = $db->prepare('INSERT INTO payment_import_errors (upload_batch_id, row_number, raw_row_json, error_message) VALUES (?, ?, ?, ?)');
            foreach ($errors as $e) {
                $errStmt->execute([$batchId, $e['rowNumber'], json_encode($e['raw']), substr($e['errorMessage'], 0, 255)]);
            }

            $txStmt = $db->prepare(
                "INSERT INTO payment_transactions (
                    organization_id, client_id, case_id, agreement_id, source_reference,
                    amount, payment_type, actual_payment_at, decision,
                    attributed_owner_id, ownership_history_id, attribution_status,
                    upload_batch_id, created_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'PENDING_REVIEW', ?, ?, ?, ?, ?)"
            );
            $attrStmt = $db->prepare(
                'INSERT INTO payment_attributions (
                    payment_transaction_id, attributed_owner_id, ownership_history_id, attribution_status, resolved_at
                ) VALUES (?, ?, ?, ?, ?)'
            );

            $exceptionRows = 0;
            foreach ($validatedRows as $item) {
                $attr = $item['attr'];
                if ($attr['attributionStatus'] !== 'ATTRIBUTED') {
                    $exceptionRows++;
                }
                $txStmt->execute([
                    $orgId,
                    $clientId,
                    $item['caseId'],
                    $item['agreementId'],
                    $item['sourceRef'],
                    Money::paiseToDecimalString($item['amountPaise']),
                    $item['typeRaw'],
                    $item['actualPaymentDb'],
                    $attr['attributedOwnerId'],
                    $attr['ownershipHistoryId'],
                    $attr['attributionStatus'],
                    $batchId,
                    $nowDb,
                ]);
                $txId = (int) $db->lastInsertId();
                $attrStmt->execute([
                    $txId,
                    $attr['attributedOwnerId'],
                    $attr['ownershipHistoryId'],
                    $attr['attributionStatus'],
                    $nowDb,
                ]);
            }

            Audit::record(
                $db,
                $orgId,
                $clientId,
                (int) $user['id'],
                (string) $user['role_code'],
                'PAYMENTS_UPLOADED',
                'payment_upload_batch',
                $batchId,
                null,
                ['validRows' => count($validatedRows), 'errorRows' => count($errors), 'exceptionRows' => $exceptionRows],
                $ipAddress,
                $requestRef
            );

            return [
                'batchId' => $batchId,
                'totalRows' => count($rows),
                'validRows' => count($validatedRows),
                'errorRows' => count($errors),
                'exceptionRows' => $exceptionRows,
                'errors' => array_map(static fn($e) => ['rowNumber' => $e['rowNumber'], 'errorMessage' => $e['errorMessage']], array_slice($errors, 0, 40)),
            ];
        });

        Response::json(array_merge(['ok' => true], $summary), 201);
    }

    public static function parseBatch(PDO $pdo, array $user): never
    {
        Security::requireManagement($user);
        if (!Security::checkRateLimit('payment_upload', (string) $user['id'], 20, 60)) {
            Response::error('Too many payment upload requests. Please wait one minute.', 429);
        }
        $clientId = (int) ($_POST['clientId'] ?? 0);
        if ($clientId <= 0 || !Security::userCanAccessClient($pdo, $user, $clientId)) {
            Response::error('Valid authorized clientId is required.', 400);
        }
        if (empty($_FILES['file']) || ($_FILES['file']['error'] ?? UPLOAD_ERR_NO_FILE) !== UPLOAD_ERR_OK) {
            Response::error('Upload a CSV or XLSX payment sheet.', 400);
        }

        $bytes = file_get_contents($_FILES['file']['tmp_name']);
        $fileName = (string) $_FILES['file']['name'];
        $parsed = SpreadsheetParser::parse((string) $bytes, $fileName);
        $headers = $parsed['headers'];
        $rows = $parsed['rows'];

        $suggestedMapping = [];
        foreach (self::FIELD_ALIASES as $field => $aliases) {
            foreach ($headers as $h) {
                if (in_array(strtolower(trim($h)), $aliases, true)) {
                    $suggestedMapping[$field] = $h;
                    break;
                }
            }
        }

        $batchId = Database::transaction(function (PDO $db) use ($user, $clientId, $fileName, $rows, $suggestedMapping) {
            $nowDb = Time::nowUtcDb();
            $db->prepare(
                "INSERT INTO payment_upload_batches (
                    organization_id, client_id, file_name, uploaded_by, total_rows, valid_rows, error_rows, status, mapping_json, created_at
                ) VALUES (?, ?, ?, ?, ?, 0, 0, 'PARSED', ?, ?)"
            )->execute([
                (int) $user['organization_id'],
                $clientId,
                $fileName,
                (int) $user['id'],
                count($rows),
                json_encode($suggestedMapping),
                $nowDb,
            ]);
            $id = (int) $db->lastInsertId();
            $ins = $db->prepare('INSERT INTO payment_upload_staged_rows (upload_batch_id, row_number, raw_row_json) VALUES (?, ?, ?)');
            foreach ($rows as $idx => $r) {
                $ins->execute([$id, $idx + 2, json_encode($r)]);
            }
            return $id;
        });

        Response::json([
            'batchId' => $batchId,
            'fileName' => $fileName,
            'totalRows' => count($rows),
            'headers' => $headers,
            'suggestedMapping' => $suggestedMapping,
            'sampleRows' => array_slice($rows, 0, 6),
        ]);
    }

    private static function validateStagedRow(PDO $db, array $raw, array $mapping, int $orgId, int $clientId, array &$seenRefs): array
    {
        $agreementId = trim((string) ($raw[$mapping['agreement_id'] ?? ''] ?? ''));
        $sourceRef = trim((string) ($raw[$mapping['source_reference'] ?? ''] ?? ''));
        $amountRaw = $raw[$mapping['amount'] ?? ''] ?? null;
        $typeRaw = strtoupper(trim((string) ($raw[$mapping['payment_type'] ?? ''] ?? '')));

        $dateRaw = !empty($mapping['actual_date']) ? ($raw[$mapping['actual_date']] ?? '') : '';
        $timeRaw = !empty($mapping['actual_time']) ? ($raw[$mapping['actual_time']] ?? '') : '';
        if (!empty($mapping['combined_datetime']) && isset($raw[$mapping['combined_datetime']]) && trim((string) $raw[$mapping['combined_datetime']]) !== '') {
            $combo = trim((string) $raw[$mapping['combined_datetime']]);
            $parts = preg_split('/[T\s]+/', $combo);
            if ($parts && count($parts) >= 2) {
                $dateRaw = $parts[0];
                $timeRaw = $parts[1];
            }
        }

        $rowErrors = [];
        if ($agreementId === '') {
            $rowErrors[] = 'Missing Agreement ID';
        }
        if ($sourceRef === '') {
            $rowErrors[] = 'Missing Source Reference';
        }

        $amountPaise = Money::parseToPaise($amountRaw, false, false);
        if ($amountPaise === null || $amountPaise <= 0) {
            $rowErrors[] = 'Invalid positive amount "' . (string) ($amountRaw ?? '') . '"';
        }
        if (!in_array($typeRaw, ['DAC', 'ECS', 'SPECIAL'], true)) {
            $rowErrors[] = "Invalid Payment Type \"{$typeRaw}\" (must be DAC, ECS, or SPECIAL)";
        }

        $actualPaymentDb = Time::parsePaymentTimestampToDb($dateRaw, $timeRaw);
        if ($actualPaymentDb === null) {
            $rowErrors[] = 'Invalid or missing Actual Payment Date/Time';
        }

        $caseRow = null;
        if ($agreementId !== '') {
            $cs = $db->prepare('SELECT id FROM cases WHERE organization_id = ? AND client_id = ? AND agreement_id = ?');
            $cs->execute([$orgId, $clientId, $agreementId]);
            $caseRow = $cs->fetch() ?: null;
            if (!$caseRow) {
                $rowErrors[] = "Agreement ID \"{$agreementId}\" not found for selected client";
            }
        }

        if ($sourceRef !== '') {
            if (isset($seenRefs[$sourceRef])) {
                $rowErrors[] = "Duplicate Source Reference \"{$sourceRef}\" inside file";
            } else {
                $ds = $db->prepare('SELECT id FROM payment_transactions WHERE organization_id = ? AND client_id = ? AND source_reference = ?');
                $ds->execute([$orgId, $clientId, $sourceRef]);
                if ($ds->fetch()) {
                    $rowErrors[] = "Duplicate Source Reference \"{$sourceRef}\" already exists";
                }
            }
        }

        if (count($rowErrors) > 0) {
            return ['valid' => false, 'errors' => $rowErrors];
        }

        $seenRefs[$sourceRef] = true;
        $attr = PaymentAttributionService::resolveAtTimestamp($db, (int) $caseRow['id'], $actualPaymentDb);

        return [
            'valid' => true,
            'agreementId' => $agreementId,
            'sourceRef' => $sourceRef,
            'amountPaise' => $amountPaise,
            'typeRaw' => $typeRaw,
            'actualPaymentDb' => $actualPaymentDb,
            'caseId' => (int) $caseRow['id'],
            'attributedOwnerId' => $attr['attributedOwnerId'],
            'ownershipHistoryId' => $attr['ownershipHistoryId'],
            'attributionStatus' => $attr['attributionStatus'],
            'errors' => [],
        ];
    }

    public static function validateBatch(PDO $pdo, array $user, int $batchId): never
    {
        Security::requireManagement($user);
        $orgId = (int) $user['organization_id'];
        $bStmt = $pdo->prepare('SELECT * FROM payment_upload_batches WHERE id = ? AND organization_id = ?');
        $bStmt->execute([$batchId, $orgId]);
        $batch = $bStmt->fetch();
        if (!$batch) {
            Response::error('Payment batch not found.', 404);
        }
        if ($batch['status'] === 'COMMITTED') {
            Response::error('This payment batch has already been committed.', 409);
        }

        $body = Response::jsonBody();
        $mapping = is_array($body['mapping'] ?? null) ? $body['mapping'] : [];
        if (
            empty($mapping['agreement_id']) ||
            empty($mapping['source_reference']) ||
            empty($mapping['amount']) ||
            empty($mapping['payment_type']) ||
            (empty($mapping['combined_datetime']) && (empty($mapping['actual_date']) || empty($mapping['actual_time'])))
        ) {
            Response::error('Column mapping must include Agreement ID, Source Reference, Amount, Payment Type, and Date/Time.', 400);
        }

        $clientId = (int) $batch['client_id'];
        $stStmt = $pdo->prepare('SELECT row_number, raw_row_json FROM payment_upload_staged_rows WHERE upload_batch_id = ? ORDER BY row_number ASC');
        $stStmt->execute([$batchId]);
        $staged = $stStmt->fetchAll();

        $uStmt = $pdo->prepare('SELECT id, name FROM users WHERE organization_id = ?');
        $uStmt->execute([$orgId]);
        $userMap = [];
        foreach ($uStmt->fetchAll() as $u) {
            $userMap[(int) $u['id']] = (string) $u['name'];
        }

        $seenRefs = [];
        $validRows = 0;
        $errorRows = 0;
        $exceptionRows = 0;
        $previewItems = [];
        $errors = [];

        Database::transaction(function (PDO $db) use ($batchId, $staged, $mapping, $orgId, $clientId, $userMap, &$seenRefs, &$validRows, &$errorRows, &$exceptionRows, &$previewItems, &$errors) {
            $db->prepare('DELETE FROM payment_import_errors WHERE upload_batch_id = ?')->execute([$batchId]);
            $errStmt = $db->prepare('INSERT INTO payment_import_errors (upload_batch_id, row_number, raw_row_json, error_message) VALUES (?, ?, ?, ?)');

            foreach ($staged as $r) {
                $raw = json_decode((string) $r['raw_row_json'], true) ?: [];
                $checked = self::validateStagedRow($db, $raw, $mapping, $orgId, $clientId, $seenRefs);
                if (!$checked['valid']) {
                    $errorRows++;
                    $msg = implode('; ', $checked['errors']);
                    $errStmt->execute([$batchId, (int) $r['row_number'], (string) $r['raw_row_json'], substr($msg, 0, 255)]);
                    $errors[] = ['rowNumber' => (int) $r['row_number'], 'errorMessage' => $msg];
                } else {
                    $validRows++;
                    if ($checked['attributionStatus'] !== 'ATTRIBUTED') {
                        $exceptionRows++;
                    }
                    if (count($previewItems) < 40) {
                        $oid = $checked['attributedOwnerId'];
                        $previewItems[] = [
                            'rowNumber' => (int) $r['row_number'],
                            'agreementId' => $checked['agreementId'],
                            'sourceRef' => $checked['sourceRef'],
                            'amountPaise' => $checked['amountPaise'],
                            'paymentType' => $checked['typeRaw'],
                            'actualPaymentAt' => Time::dbToIso($checked['actualPaymentDb']),
                            'attributionStatus' => $checked['attributionStatus'],
                            'attributedOwnerName' => $oid ? ($userMap[$oid] ?? "User #{$oid}") : 'Unattributed',
                        ];
                    }
                }
            }

            $db->prepare("UPDATE payment_upload_batches SET status = 'VALIDATED', mapping_json = ?, valid_rows = ?, error_rows = ? WHERE id = ?")
                ->execute([json_encode($mapping), $validRows, $errorRows, $batchId]);
        });

        Response::json([
            'batchId' => $batchId,
            'totalRows' => count($staged),
            'validRows' => $validRows,
            'errorRows' => $errorRows,
            'exceptionRows' => $exceptionRows,
            'previewItems' => $previewItems,
            'errors' => array_slice($errors, 0, 60),
        ]);
    }

    public static function commitBatch(PDO $pdo, array $user, int $batchId, ?string $ipAddress, ?string $requestRef): never
    {
        Security::requireManagement($user);
        $body = Response::jsonBody();
        $skipErrors = (bool) ($body['skipErrors'] ?? false);
        $orgId = (int) $user['organization_id'];

        try {
            $result = Database::transaction(function (PDO $db) use ($orgId, $batchId, $skipErrors, $user, $ipAddress, $requestRef) {
                $bStmt = $db->prepare('SELECT * FROM payment_upload_batches WHERE id = ? AND organization_id = ? FOR UPDATE');
                $bStmt->execute([$batchId, $orgId]);
                $batch = $bStmt->fetch();
                if (!$batch) {
                    Response::error('Payment batch not found.', 404);
                }
                if ($batch['status'] === 'COMMITTED') {
                    Response::error('This payment batch was already committed.', 409);
                }
                if ($batch['status'] !== 'VALIDATED') {
                    throw new RuntimeException('Validate column mapping before committing this payment batch.');
                }
                if ((int) $batch['error_rows'] > 0 && !$skipErrors) {
                    throw new RuntimeException("Batch has {$batch['error_rows']} invalid row(s). Resolve or choose \"Commit Valid Rows Only\".");
                }

                $mapping = json_decode((string) ($batch['mapping_json'] ?? '{}'), true) ?: [];
                $clientId = (int) $batch['client_id'];
                $stStmt = $db->prepare('SELECT row_number, raw_row_json FROM payment_upload_staged_rows WHERE upload_batch_id = ? ORDER BY row_number ASC');
                $stStmt->execute([$batchId]);
                $staged = $stStmt->fetchAll();

                $nowDb = Time::nowUtcDb();
                $seenRefs = [];
                $inserted = 0;
                $exceptionRows = 0;
                $skipped = 0;

                $txStmt = $db->prepare(
                    "INSERT INTO payment_transactions (
                        organization_id, client_id, case_id, agreement_id, source_reference,
                        amount, payment_type, actual_payment_at, decision,
                        attributed_owner_id, ownership_history_id, attribution_status,
                        upload_batch_id, created_at
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'PENDING_REVIEW', ?, ?, ?, ?, ?)"
                );
                $attrStmt = $db->prepare(
                    'INSERT INTO payment_attributions (
                        payment_transaction_id, attributed_owner_id, ownership_history_id, attribution_status, resolved_at
                    ) VALUES (?, ?, ?, ?, ?)'
                );

                foreach ($staged as $r) {
                    $raw = json_decode((string) $r['raw_row_json'], true) ?: [];
                    $checked = self::validateStagedRow($db, $raw, $mapping, $orgId, $clientId, $seenRefs);
                    if (!$checked['valid']) {
                        $skipped++;
                        continue;
                    }
                    if ($checked['attributionStatus'] !== 'ATTRIBUTED') {
                        $exceptionRows++;
                    }
                    $txStmt->execute([
                        $orgId,
                        $clientId,
                        $checked['caseId'],
                        $checked['agreementId'],
                        $checked['sourceRef'],
                        Money::paiseToDecimalString($checked['amountPaise']),
                        $checked['typeRaw'],
                        $checked['actualPaymentDb'],
                        $checked['attributedOwnerId'],
                        $checked['ownershipHistoryId'],
                        $checked['attributionStatus'],
                        $batchId,
                        $nowDb,
                    ]);
                    $txId = (int) $db->lastInsertId();
                    $attrStmt->execute([
                        $txId,
                        $checked['attributedOwnerId'],
                        $checked['ownershipHistoryId'],
                        $checked['attributionStatus'],
                        $nowDb,
                    ]);
                    $inserted++;
                }

                if ($inserted === 0) {
                    throw new RuntimeException('Zero valid payment rows remained to commit.');
                }

                $db->prepare("UPDATE payment_upload_batches SET status = 'COMMITTED', valid_rows = ?, error_rows = ? WHERE id = ?")
                    ->execute([$inserted, $skipped, $batchId]);
                $db->prepare('DELETE FROM payment_upload_staged_rows WHERE upload_batch_id = ?')->execute([$batchId]);

                Audit::record(
                    $db,
                    $orgId,
                    $clientId,
                    (int) $user['id'],
                    (string) $user['role_code'],
                    'PAYMENTS_UPLOAD_COMMITTED',
                    'payment_upload_batch',
                    $batchId,
                    null,
                    ['validRows' => $inserted, 'errorRows' => $skipped, 'exceptionRows' => $exceptionRows],
                    $ipAddress,
                    $requestRef
                );

                return ['batchId' => $batchId, 'validRows' => $inserted, 'errorRows' => $skipped, 'exceptionRows' => $exceptionRows];
            });

            Response::json(array_merge(['ok' => true], $result), 201);
        } catch (RuntimeException $e) {
            Response::error($e->getMessage(), 400);
        }
    }

    public static function exportBatchErrors(PDO $pdo, array $user, int $batchId): never
    {
        Security::requireManagement($user);
        $bStmt = $pdo->prepare('SELECT id FROM payment_upload_batches WHERE id = ? AND organization_id = ?');
        $bStmt->execute([$batchId, (int) $user['organization_id']]);
        if (!$bStmt->fetch()) {
            Response::error('Payment batch not found.', 404);
        }
        $stmt = $pdo->prepare('SELECT row_number, error_message, raw_row_json FROM payment_import_errors WHERE upload_batch_id = ? ORDER BY row_number ASC');
        $stmt->execute([$batchId]);
        $lines = ['Row Number,Error Message,Raw Data'];
        foreach ($stmt->fetchAll() as $r) {
            $lines[] = implode(',', [
                Security::sanitizeCsvCell($r['row_number']),
                Security::sanitizeCsvCell($r['error_message']),
                Security::sanitizeCsvCell($r['raw_row_json']),
            ]);
        }
        Response::csv("payment_errors_{$batchId}.csv", $lines);
    }

    public static function decide(PDO $pdo, array $user, int $txId, ?string $ipAddress, ?string $requestRef): never
    {
        Security::requireManagement($user);
        $body = Response::jsonBody();
        $decision = strtoupper(trim((string) ($body['decision'] ?? '')));
        $remarks = trim((string) ($body['remarks'] ?? ''));
        if ($decision !== 'PAID' && $decision !== 'UNPAID') {
            Response::error('Decision must be PAID or UNPAID.', 400);
        }

        try {
            Database::transaction(function (PDO $db) use ($user, $txId, $decision, $remarks, $ipAddress, $requestRef) {
                $orgId = (int) $user['organization_id'];
                $nowDb = Time::nowUtcDb();

                $stmt = $db->prepare('SELECT * FROM payment_transactions WHERE id = ? AND organization_id = ? FOR UPDATE');
                $stmt->execute([$txId, $orgId]);
                $tx = $stmt->fetch();
                if (!$tx) {
                    throw new RuntimeException('Payment transaction not found.');
                }
                if ($tx['decision'] === 'REVERSED') {
                    throw new RuntimeException('Reversed transactions cannot be changed directly.');
                }

                $oldDecision = (string) $tx['decision'];
                $db->prepare('UPDATE payment_transactions SET decision = ?, decision_maker_id = ?, decision_at = ? WHERE id = ?')
                    ->execute([$decision, (int) $user['id'], $nowDb, $txId]);

                $db->prepare(
                    'INSERT INTO payment_decisions (payment_transaction_id, old_decision, new_decision, decision_maker_id, remarks, decided_at)
                     VALUES (?, ?, ?, ?, ?, ?)'
                )->execute([$txId, $oldDecision, $decision, (int) $user['id'], $remarks !== '' ? $remarks : null, $nowDb]);

                SettlementService::syncOnPaymentChange(
                    $db,
                    (int) $tx['case_id'],
                    $orgId,
                    (int) $user['id'],
                    $txId,
                    "Payment {$tx['source_reference']} marked {$decision}" . ($remarks !== '' ? ": {$remarks}" : ''),
                    $nowDb
                );

                Audit::record(
                    $db,
                    $orgId,
                    (int) $tx['client_id'],
                    (int) $user['id'],
                    (string) $user['role_code'],
                    "PAYMENT_MARKED_{$decision}",
                    'payment_transaction',
                    $txId,
                    ['decision' => $oldDecision],
                    ['decision' => $decision, 'remarks' => $remarks],
                    $ipAddress,
                    $requestRef
                );
            });
            Response::json(['ok' => true]);
        } catch (RuntimeException $e) {
            Response::error($e->getMessage(), 400);
        }
    }

    public static function reverse(PDO $pdo, array $user, int $txId, ?string $ipAddress, ?string $requestRef): never
    {
        Security::requireManagement($user);
        $body = Response::jsonBody();
        $reason = trim((string) ($body['reason'] ?? ''));
        if ($reason === '') {
            Response::error('Reversal reason is mandatory.', 400);
        }

        try {
            Database::transaction(function (PDO $db) use ($user, $txId, $reason, $ipAddress, $requestRef) {
                $orgId = (int) $user['organization_id'];
                $nowDb = Time::nowUtcDb();

                $stmt = $db->prepare('SELECT * FROM payment_transactions WHERE id = ? AND organization_id = ? FOR UPDATE');
                $stmt->execute([$txId, $orgId]);
                $tx = $stmt->fetch();
                if (!$tx) {
                    throw new RuntimeException('Payment transaction not found.');
                }
                if ($tx['decision'] === 'REVERSED') {
                    throw new RuntimeException('Transaction is already reversed.');
                }

                $revRef = 'REV-' . strtoupper(bin2hex(random_bytes(4)));
                $db->prepare(
                    'INSERT INTO payment_reversals (payment_transaction_id, reversal_reference, amount, reason, reversed_by, reversed_at)
                     VALUES (?, ?, ?, ?, ?, ?)'
                )->execute([$txId, $revRef, (string) $tx['amount'], $reason, (int) $user['id'], $nowDb]);

                $oldDecision = (string) $tx['decision'];
                $db->prepare("UPDATE payment_transactions SET decision = 'REVERSED', decision_maker_id = ?, decision_at = ? WHERE id = ?")
                    ->execute([(int) $user['id'], $nowDb, $txId]);

                $db->prepare(
                    "INSERT INTO payment_decisions (payment_transaction_id, old_decision, new_decision, decision_maker_id, remarks, decided_at)
                     VALUES (?, ?, 'REVERSED', ?, ?, ?)"
                )->execute([$txId, $oldDecision, (int) $user['id'], "Reversal {$revRef}: {$reason}", $nowDb]);

                if ($oldDecision === 'PAID') {
                    SettlementService::syncOnPaymentChange(
                        $db,
                        (int) $tx['case_id'],
                        $orgId,
                        (int) $user['id'],
                        $txId,
                        "Payment {$tx['source_reference']} reversed ({$revRef}): {$reason}",
                        $nowDb
                    );
                }

                Audit::record(
                    $db,
                    $orgId,
                    (int) $tx['client_id'],
                    (int) $user['id'],
                    (string) $user['role_code'],
                    'PAYMENT_REVERSED',
                    'payment_transaction',
                    $txId,
                    null,
                    ['reversalReference' => $revRef, 'reason' => $reason, 'previousDecision' => $oldDecision],
                    $ipAddress,
                    $requestRef
                );
            });
            Response::json(['ok' => true]);
        } catch (RuntimeException $e) {
            Response::error($e->getMessage(), 400);
        }
    }

    public static function resolveAttribution(PDO $pdo, array $user, int $txId, ?string $ipAddress, ?string $requestRef): never
    {
        Security::requireManagement($user);
        $body = Response::jsonBody();
        $ownerId = (int) ($body['ownerId'] ?? 0);
        if ($ownerId <= 0) {
            Response::error('Select an executive to resolve attribution.', 400);
        }

        try {
            Database::transaction(function (PDO $db) use ($user, $txId, $ownerId, $ipAddress, $requestRef) {
                $orgId = (int) $user['organization_id'];
                $nowDb = Time::nowUtcDb();

                $stmt = $db->prepare('SELECT * FROM payment_transactions WHERE id = ? AND organization_id = ? FOR UPDATE');
                $stmt->execute([$txId, $orgId]);
                $tx = $stmt->fetch();
                if (!$tx) {
                    throw new RuntimeException('Payment transaction not found.');
                }

                $empStmt = $db->prepare("SELECT id, name FROM users WHERE id = ? AND organization_id = ? AND role_code = 'EMPLOYEE'");
                $empStmt->execute([$ownerId, $orgId]);
                $emp = $empStmt->fetch();
                if (!$emp) {
                    throw new RuntimeException('Valid executive not found.');
                }

                $db->prepare("UPDATE payment_transactions SET attributed_owner_id = ?, attribution_status = 'ATTRIBUTED' WHERE id = ?")
                    ->execute([$ownerId, $txId]);

                $db->prepare(
                    "INSERT INTO payment_attributions (payment_transaction_id, attributed_owner_id, ownership_history_id, attribution_status, resolved_at)
                     VALUES (?, ?, NULL, 'MANUAL_MANAGEMENT_RESOLUTION', ?)"
                )->execute([$txId, $ownerId, $nowDb]);

                Audit::record(
                    $db,
                    $orgId,
                    (int) $tx['client_id'],
                    (int) $user['id'],
                    (string) $user['role_code'],
                    'PAYMENT_ATTRIBUTION_RESOLVED',
                    'payment_transaction',
                    $txId,
                    null,
                    ['ownerId' => $ownerId, 'ownerName' => $emp['name']],
                    $ipAddress,
                    $requestRef
                );
            });
            Response::json(['ok' => true]);
        } catch (RuntimeException $e) {
            Response::error($e->getMessage(), 400);
        }
    }

    public static function confirmSettlement(PDO $pdo, array $user, ?string $ipAddress, ?string $requestRef): never
    {
        Security::requireManagement($user);
        $body = Response::jsonBody();
        $caseId = (int) ($body['caseId'] ?? 0);
        $remarks = trim((string) ($body['remarks'] ?? ''));
        if ($caseId <= 0) {
            Response::error('caseId is required.', 400);
        }

        try {
            Database::transaction(function (PDO $db) use ($user, $caseId, $remarks, $ipAddress, $requestRef) {
                SettlementService::confirmFullSettlement(
                    $db,
                    (int) $user['organization_id'],
                    $caseId,
                    $user,
                    $remarks,
                    Time::nowUtcDb(),
                    $ipAddress,
                    $requestRef
                );
            });
            Response::json(['ok' => true]);
        } catch (RuntimeException $e) {
            Response::error($e->getMessage(), 400);
        }
    }

    public static function downgradeSettlement(PDO $pdo, array $user, ?string $ipAddress, ?string $requestRef): never
    {
        Security::requireManagement($user);
        $body = Response::jsonBody();
        $caseId = (int) ($body['caseId'] ?? 0);
        $targetSettlementStatus = strtoupper(trim((string) ($body['targetSettlementStatus'] ?? '')));
        $requestedCaseStatus = isset($body['targetCaseStatus']) ? trim((string) $body['targetCaseStatus']) : null;
        $reason = trim((string) ($body['reason'] ?? ''));

        if ($caseId <= 0 || $reason === '') {
            Response::error('caseId and mandatory downgrade reason are required.', 400);
        }
        if (!in_array($targetSettlementStatus, ['UNPAID', 'PARTIALLY_PAID', 'PENDING_SETTLEMENT_REVIEW'], true)) {
            Response::error('targetSettlementStatus must be UNPAID, PARTIALLY_PAID, or PENDING_SETTLEMENT_REVIEW.', 400);
        }

        try {
            $result = Database::transaction(function (PDO $db) use ($user, $caseId, $targetSettlementStatus, $requestedCaseStatus, $reason, $ipAddress, $requestRef) {
                return SettlementService::downgradeSettlement(
                    $db,
                    (int) $user['organization_id'],
                    $caseId,
                    $user,
                    $targetSettlementStatus,
                    $requestedCaseStatus,
                    $reason,
                    Time::nowUtcDb(),
                    $ipAddress,
                    $requestRef
                );
            });
            Response::json(array_merge(['ok' => true], $result));
        } catch (RuntimeException $e) {
            Response::error($e->getMessage(), 400);
        }
    }
}
