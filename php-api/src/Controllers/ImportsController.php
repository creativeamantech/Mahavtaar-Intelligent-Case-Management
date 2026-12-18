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
use PDO;

final class ImportsController
{
    private const ALIASES = [
        'agreement_id' => ['agreement id', 'agreement_id', 'agreement no', 'loan no', 'account no', 'lan'],
        'customer_name' => ['customer name', 'customer_name', 'applicant name', 'borrower name', 'name'],
        'mobile_number' => ['mobile', 'mobile number', 'mobile_number', 'phone', 'contact no'],
        'city' => ['city', 'location', 'branch city', 'town'],
        'bucket' => ['bucket', 'dpd bucket', 'bkt', 'stage'],
        'emi_amount' => ['emi', 'emi amount', 'emi_amount', 'installment'],
        'principal_outstanding' => ['pos', 'principal outstanding', 'principal_outstanding', 'outstanding', 'total pos'],
        'approximate_foreclosure_amount' => ['foreclosure', 'foreclosure amount', 'approximate_foreclosure_amount', 'fc amount'],
        'case_age_days' => ['case age', 'case_age_days', 'dpd', 'age'],
        'current_owner' => ['current owner', 'current_owner', 'owner', 'executive', 'assigned to', 'executive name', 'executive email'],
    ];

    public static function masterTemplate(): never
    {
        Response::csv('master_allocation_template.csv', [
            'Agreement ID,Customer Name,Mobile Number,City,Bucket,EMI Amount,Principal Outstanding,Approximate Foreclosure Amount,Case Age Days',
            'AGR9001001,Rohan Kulkarni,9826012345,Indore,B2,12500.00,185400.00,194200.00,45',
            'AGR9001002,Meera Deshmukh,9826098765,Pune,B1,8400.00,96200.00,101000.00,22',
        ]);
    }

    public static function listBatches(PDO $pdo, array $user): never
    {
        Security::requireManagement($user);
        $stmt = $pdo->prepare(
            'SELECT ib.*, cl.name AS client_name, u.name AS uploaded_by_name
             FROM import_batches ib
             JOIN clients cl ON cl.id = ib.client_id
             JOIN users u ON u.id = ib.uploaded_by
             WHERE ib.organization_id = ? ORDER BY ib.id DESC LIMIT 30'
        );
        $stmt->execute([$user['organization_id']]);
        Response::json(['batches' => $stmt->fetchAll()]);
    }

    public static function parseMaster(PDO $pdo, array $user): never
    {
        Security::requireManagement($user);
        if (!Security::checkRateLimit('master_import', (string) $user['id'], 15, 60)) {
            Response::error('Too many import upload attempts. Please wait one minute.', 429);
        }
        $clientId = (int) ($_POST['clientId'] ?? 0);
        if (!$clientId || !Security::userCanAccessClient($pdo, $user, $clientId)) {
            Response::error('Valid authorized clientId is required.', 400);
        }
        if (empty($_FILES['file']) || ($_FILES['file']['error'] ?? UPLOAD_ERR_NO_FILE) !== UPLOAD_ERR_OK) {
            Response::error('Please upload a CSV or XLSX file.', 400);
        }
        $bytes = file_get_contents($_FILES['file']['tmp_name']);
        $fileName = (string) $_FILES['file']['name'];
        $parsed = SpreadsheetParser::parse((string) $bytes, $fileName);
        $headers = $parsed['headers'];
        $rows = $parsed['rows'];

        $suggestedMapping = [];
        foreach (self::ALIASES as $field => $aliases) {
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
                "INSERT INTO import_batches (organization_id, client_id, import_type, file_name, uploaded_by, total_rows, status, mapping_json, created_at)
                 VALUES (?, ?, 'MASTER_ALLOCATION', ?, ?, ?, 'PREVIEW', ?, ?)"
            )->execute([$user['organization_id'], $clientId, $fileName, $user['id'], count($rows), json_encode($suggestedMapping), $nowDb]);
            $bid = (int) $db->lastInsertId();

            $insRow = $db->prepare("INSERT INTO import_rows (import_batch_id, row_number, agreement_id, action_taken, raw_json) VALUES (?, ?, NULL, 'PARSED', ?)");
            foreach ($rows as $idx => $row) {
                $insRow->execute([$bid, $idx + 2, json_encode($row, JSON_UNESCAPED_UNICODE)]);
            }
            return $bid;
        });

        Response::json([
            'batchId' => $batchId,
            'fileName' => $fileName,
            'totalRows' => count($rows),
            'headers' => $headers,
            'suggestedMapping' => $suggestedMapping,
            'sampleRows' => array_slice($rows, 0, 8),
        ]);
    }

    public static function validateMaster(PDO $pdo, array $user, int $batchId): never
    {
        Security::requireManagement($user);
        $orgId = (int) $user['organization_id'];
        $stmt = $pdo->prepare('SELECT * FROM import_batches WHERE id = ? AND organization_id = ?');
        $stmt->execute([$batchId, $orgId]);
        $batch = $stmt->fetch();
        if (!$batch) {
            Response::error('Import batch not found.', 404);
        }
        if ($batch['status'] !== 'PREVIEW') {
            Response::error('This import batch has already been finalized.', 409);
        }

        $body = Response::jsonBody();
        $mapping = is_array($body['mapping'] ?? null) ? $body['mapping'] : [];
        if (empty($mapping['agreement_id']) || empty($mapping['customer_name']) || empty($mapping['principal_outstanding'])) {
            Response::error('Column mapping must include Agreement ID, Customer Name, and Principal Outstanding.', 400);
        }

        $rStmt = $pdo->prepare('SELECT id, row_number, raw_json FROM import_rows WHERE import_batch_id = ? ORDER BY row_number ASC');
        $rStmt->execute([$batchId]);
        $rawRows = $rStmt->fetchAll();

        $clientId = (int) $batch['client_id'];
        $seen = [];
        $insertCount = 0;
        $updateCount = 0;
        $errorCount = 0;
        $previewItems = [];
        $errorsList = [];

        Database::transaction(function (PDO $db) use ($orgId, $clientId, $batchId, $rawRows, $mapping, &$seen, &$insertCount, &$updateCount, &$errorCount, &$previewItems, &$errorsList) {
            $db->prepare('DELETE FROM import_errors WHERE import_batch_id = ?')->execute([$batchId]);
            $updRow = $db->prepare('UPDATE import_rows SET agreement_id = ?, action_taken = ? WHERE id = ?');
            $insErr = $db->prepare('INSERT INTO import_errors (import_batch_id, row_number, agreement_id, error_code, error_message, raw_json) VALUES (?, ?, ?, ?, ?, ?)');
            $chkCase = $db->prepare('SELECT c.id, c.current_owner_id, u.name AS current_owner_name, u.email AS current_owner_email FROM cases c LEFT JOIN users u ON u.id = c.current_owner_id WHERE c.organization_id = ? AND c.client_id = ? AND c.agreement_id = ?');

            foreach ($rawRows as $r) {
                $obj = json_decode((string) $r['raw_json'], true) ?: [];
                $agreementId = trim((string) ($obj[$mapping['agreement_id']] ?? ''));
                $customerName = trim((string) ($obj[$mapping['customer_name']] ?? ''));
                $posRaw = $obj[$mapping['principal_outstanding']] ?? null;
                $posPaise = Money::parseToPaise($posRaw);
                $emiRaw = !empty($mapping['emi_amount']) ? ($obj[$mapping['emi_amount']] ?? 0) : 0;
                $emiPaise = !empty($mapping['emi_amount']) ? Money::parseToPaise($emiRaw) : 0;
                $fcRaw = !empty($mapping['approximate_foreclosure_amount']) ? ($obj[$mapping['approximate_foreclosure_amount']] ?? 0) : 0;
                $fcPaise = !empty($mapping['approximate_foreclosure_amount']) ? Money::parseToPaise($fcRaw) : 0;

                $rowErrors = [];
                if ($agreementId === '') {
                    $rowErrors[] = ['code' => 'VALIDATION_ERROR', 'msg' => 'Missing Agreement ID'];
                }
                if ($customerName === '') {
                    $rowErrors[] = ['code' => 'VALIDATION_ERROR', 'msg' => 'Missing Customer Name'];
                }
                if ($posPaise === null) {
                    $rowErrors[] = ['code' => 'VALIDATION_ERROR', 'msg' => 'Invalid POS amount "' . (string) ($posRaw ?? '') . '"'];
                }
                if (!empty($mapping['emi_amount']) && trim((string) ($obj[$mapping['emi_amount']] ?? '')) !== '' && $emiPaise === null) {
                    $rowErrors[] = ['code' => 'VALIDATION_ERROR', 'msg' => 'Invalid EMI amount'];
                }
                if (!empty($mapping['approximate_foreclosure_amount']) && trim((string) ($obj[$mapping['approximate_foreclosure_amount']] ?? '')) !== '' && $fcPaise === null) {
                    $rowErrors[] = ['code' => 'VALIDATION_ERROR', 'msg' => 'Invalid Foreclosure amount'];
                }
                if ($agreementId !== '' && isset($seen[$agreementId])) {
                    $rowErrors[] = ['code' => 'DUPLICATE_AGREEMENT', 'msg' => "Duplicate Agreement ID \"{$agreementId}\" in file"];
                }

                $existing = null;
                if ($agreementId !== '' && count($rowErrors) === 0) {
                    $chkCase->execute([$orgId, $clientId, $agreementId]);
                    $existing = $chkCase->fetch() ?: null;
                }

                if ($existing !== null && !empty($mapping['current_owner'])) {
                    $importedOwnerRaw = trim((string) ($obj[$mapping['current_owner']] ?? ''));
                    if ($importedOwnerRaw !== '') {
                        $normImp = strtolower($importedOwnerRaw);
                        $dbName = strtolower(trim((string) ($existing['current_owner_name'] ?? '')));
                        $dbEmail = strtolower(trim((string) ($existing['current_owner_email'] ?? '')));
                        $dbUnassigned = $existing['current_owner_id'] === null;
                        $matches = $dbUnassigned ? ($normImp === 'unassigned') : ($normImp === $dbName || ($dbEmail !== '' && $normImp === $dbEmail));
                        if (!$matches) {
                            $dbLabel = $dbUnassigned ? 'Unassigned' : (string) ($existing['current_owner_name'] ?: "User #{$existing['current_owner_id']}");
                            $rowErrors[] = [
                                'code' => 'OWNER_MISMATCH',
                                'msg' => "Owner mismatch for \"{$agreementId}\": import has \"{$importedOwnerRaw}\", database has \"{$dbLabel}\" (ownership cannot be overwritten via Master Import)",
                            ];
                        }
                    }
                }

                if (count($rowErrors) > 0) {
                    $errorCount++;
                    $msg = implode('; ', array_column($rowErrors, 'msg'));
                    $hasOwnerMismatch = count(array_filter($rowErrors, static fn($e) => $e['code'] === 'OWNER_MISMATCH')) > 0;
                    $errCode = $hasOwnerMismatch ? 'OWNER_MISMATCH' : $rowErrors[0]['code'];
                    $updRow->execute([$agreementId ?: null, 'ERROR', $r['id']]);
                    $insErr->execute([$batchId, $r['row_number'], $agreementId ?: null, $errCode, $msg, $r['raw_json']]);
                    $errorsList[] = ['rowNumber' => (int) $r['row_number'], 'agreementId' => $agreementId, 'errorCode' => $errCode, 'errorMessage' => $msg];
                    continue;
                }

                $seen[$agreementId] = true;
                $action = $existing !== null ? 'UPDATE' : 'INSERT';
                if ($existing !== null) {
                    $updateCount++;
                } else {
                    $insertCount++;
                }
                $updRow->execute([$agreementId, $action, $r['id']]);

                if (count($previewItems) < 30) {
                    $previewItems[] = [
                        'rowNumber' => (int) $r['row_number'],
                        'action' => $action,
                        'agreementId' => $agreementId,
                        'customerName' => $customerName,
                        'city' => !empty($mapping['city']) ? trim((string) ($obj[$mapping['city']] ?? '')) : '',
                        'bucket' => !empty($mapping['bucket']) ? trim((string) ($obj[$mapping['bucket']] ?? '')) : '',
                        'emiPaise' => $emiPaise ?? 0,
                        'posPaise' => $posPaise,
                    ];
                }
            }

            $db->prepare('UPDATE import_batches SET mapping_json = ?, inserted_rows = ?, updated_rows = ?, error_rows = ? WHERE id = ?')
                ->execute([json_encode($mapping), $insertCount, $updateCount, $errorCount, $batchId]);
        });

        Response::json([
            'batchId' => $batchId,
            'totalRows' => count($rawRows),
            'insertCount' => $insertCount,
            'updateCount' => $updateCount,
            'errorCount' => $errorCount,
            'previewItems' => $previewItems,
            'errors' => array_slice($errorsList, 0, 50),
        ]);
    }

    public static function commitMaster(PDO $pdo, array $user, int $batchId): never
    {
        Security::requireManagement($user);
        $orgId = (int) $user['organization_id'];
        $body = Response::jsonBody();
        $skipErrors = !empty($body['skipErrors']);

        $summary = Database::transaction(function (PDO $db) use ($orgId, $user, $batchId, $skipErrors) {
            $bStmt = $db->prepare('SELECT * FROM import_batches WHERE id = ? AND organization_id = ? FOR UPDATE');
            $bStmt->execute([$batchId, $orgId]);
            $batch = $bStmt->fetch();
            if (!$batch) {
                Response::error('Import batch not found.', 404);
            }
            if ($batch['status'] !== 'PREVIEW') {
                Response::error('This import batch was already committed or closed.', 409);
            }
            if ((int) $batch['error_rows'] > 0 && !$skipErrors) {
                Response::error("Batch has {$batch['error_rows']} validation error(s). Review the error report or choose \"Commit Valid Rows Only\".", 400);
            }

            $mapping = json_decode((string) ($batch['mapping_json'] ?: '{}'), true);
            $clientId = (int) $batch['client_id'];
            $rStmt = $db->prepare("SELECT row_number, agreement_id, action_taken, raw_json FROM import_rows WHERE import_batch_id = ? AND action_taken IN ('INSERT', 'UPDATE') ORDER BY row_number ASC");
            $rStmt->execute([$batchId]);
            $rows = $rStmt->fetchAll();
            if (count($rows) === 0) {
                Response::error('No valid rows available to commit.', 400);
            }

            $nowDb = Time::nowUtcDb();
            $inserted = 0;
            $updated = 0;

            $selCase = $db->prepare('SELECT * FROM cases WHERE organization_id = ? AND client_id = ? AND agreement_id = ? FOR UPDATE');
            $insCase = $db->prepare("INSERT INTO cases (organization_id, client_id, agreement_id, customer_name, mobile_number, city, bucket, emi_amount, principal_outstanding, approximate_foreclosure_amount, current_owner_id, case_status, settlement_status, is_locked, case_age_days, version, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, 'Unassigned', 'UNPAID', 0, ?, 1, ?, ?)");
            $insStatus = $db->prepare("INSERT INTO case_status_history (organization_id, client_id, case_id, old_status, new_status, changed_by, reason, created_at) VALUES (?, ?, ?, NULL, 'Unassigned', ?, ?, ?)");
            $insAttr = $db->prepare('INSERT INTO case_attributes_history (organization_id, client_id, case_id, attribute_name, old_value, new_value, effective_from, changed_by, import_batch_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
            $updCase = $db->prepare('UPDATE cases SET customer_name = ?, mobile_number = COALESCE(?, mobile_number), city = COALESCE(?, city), bucket = COALESCE(?, bucket), emi_amount = ?, principal_outstanding = ?, approximate_foreclosure_amount = ?, case_age_days = ?, version = version + 1, updated_at = ? WHERE id = ?');

            foreach ($rows as $r) {
                $obj = json_decode((string) $r['raw_json'], true) ?: [];
                $agreementId = (string) $r['agreement_id'];
                $customerName = trim((string) ($obj[$mapping['customer_name']] ?? ''));
                $mobile = !empty($mapping['mobile_number']) ? (trim((string) ($obj[$mapping['mobile_number']] ?? '')) ?: null) : null;
                $city = !empty($mapping['city']) ? (trim((string) ($obj[$mapping['city']] ?? '')) ?: null) : null;
                $bucket = !empty($mapping['bucket']) ? (trim((string) ($obj[$mapping['bucket']] ?? '')) ?: null) : null;
                $emiPaise = !empty($mapping['emi_amount']) ? (Money::parseToPaise($obj[$mapping['emi_amount']] ?? 0) ?? 0) : 0;
                $posPaise = Money::parseToPaise($obj[$mapping['principal_outstanding']] ?? 0) ?? 0;
                $fcPaise = !empty($mapping['approximate_foreclosure_amount']) ? (Money::parseToPaise($obj[$mapping['approximate_foreclosure_amount']] ?? 0) ?? 0) : 0;
                $ageDays = !empty($mapping['case_age_days']) ? max(0, (int) round((float) ($obj[$mapping['case_age_days']] ?? 0))) : 0;

                $selCase->execute([$orgId, $clientId, $agreementId]);
                $existing = $selCase->fetch();
                if (!$existing) {
                    $insCase->execute([
                        $orgId,
                        $clientId,
                        $agreementId,
                        $customerName,
                        $mobile,
                        $city,
                        $bucket,
                        Money::paiseToDecimalString($emiPaise),
                        Money::paiseToDecimalString($posPaise),
                        Money::paiseToDecimalString($fcPaise),
                        $ageDays,
                        $nowDb,
                        $nowDb,
                    ]);
                    $cid = (int) $db->lastInsertId();
                    $insStatus->execute([$orgId, $clientId, $cid, $user['id'], "Master import batch #{$batchId}", $nowDb]);
                    $inserted++;
                } else {
                    $cid = (int) $existing['id'];
                    $diffs = [
                        ['customer_name', $existing['customer_name'], $customerName],
                        ['mobile_number', $existing['mobile_number'], $mobile],
                        ['city', $existing['city'], $city],
                        ['bucket', $existing['bucket'], $bucket],
                        ['emi_amount_paise', (string) Money::decimalToPaise($existing['emi_amount']), (string) $emiPaise],
                        ['principal_outstanding_paise', (string) Money::decimalToPaise($existing['principal_outstanding']), (string) $posPaise],
                        ['approximate_foreclosure_amount_paise', (string) Money::decimalToPaise($existing['approximate_foreclosure_amount']), (string) $fcPaise],
                    ];
                    foreach ($diffs as [$attr, $ov, $nv]) {
                        if (($ov ?? '') !== ($nv ?? '')) {
                            $insAttr->execute([$orgId, $clientId, $cid, $attr, $ov, $nv, $nowDb, $user['id'], $batchId, $nowDb]);
                        }
                    }
                    $updCase->execute([
                        $customerName,
                        $mobile,
                        $city,
                        $bucket,
                        Money::paiseToDecimalString($emiPaise),
                        Money::paiseToDecimalString($posPaise),
                        Money::paiseToDecimalString($fcPaise),
                        $ageDays,
                        $nowDb,
                        $cid,
                    ]);
                    $updated++;
                }
            }

            $db->prepare("UPDATE import_batches SET status = 'COMMITTED', inserted_rows = ?, updated_rows = ? WHERE id = ?")
                ->execute([$inserted, $updated, $batchId]);
            Audit::record($db, $orgId, $clientId, $user['id'], $user['role_code'], 'MASTER_IMPORT_COMMITTED', 'import_batch', $batchId, null, ['inserted' => $inserted, 'updated' => $updated]);
            return ['inserted' => $inserted, 'updated' => $updated];
        });

        Response::json(array_merge(['ok' => true, 'batchId' => $batchId], $summary));
    }

    public static function exportErrors(PDO $pdo, array $user, int $batchId): never
    {
        Security::requireManagement($user);
        $b = $pdo->prepare('SELECT id FROM import_batches WHERE id = ? AND organization_id = ?');
        $b->execute([$batchId, $user['organization_id']]);
        if (!$b->fetch()) {
            Response::error('Import batch not found.', 404);
        }
        $stmt = $pdo->prepare('SELECT row_number, agreement_id, error_code, error_message FROM import_errors WHERE import_batch_id = ? ORDER BY row_number ASC');
        $stmt->execute([$batchId]);
        $lines = ['Row Number,Agreement ID,Error Code,Error Message'];
        foreach ($stmt->fetchAll() as $e) {
            $lines[] = implode(',', array_map([Security::class, 'sanitizeCsvCell'], [$e['row_number'], $e['agreement_id'] ?? '', $e['error_code'], $e['error_message']]));
        }
        Response::csv("import_errors_batch_{$batchId}.csv", $lines);
    }
}
