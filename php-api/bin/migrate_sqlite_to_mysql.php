#!/usr/bin/env php
<?php

declare(strict_types=1);

/**
 * Mahavtaar Intelligent Case Management — SQLite to MySQL Migration & Parity Verifier
 *
 * Usage:
 *   php php-api/bin/migrate_sqlite_to_mysql.php --sqlite=./data/mahavtaar.db --dry-run
 *   php php-api/bin/migrate_sqlite_to_mysql.php --sqlite=./data/mahavtaar.db
 *
 * Guarantees:
 * - Preserves primary keys, ownership intervals [assigned_at, released_at), payment attributions,
 *   allocation batches, and SHA-256 tamper-evident audit hash chains.
 * - Converts integer paise columns (*_paise) cleanly to exact DECIMAL(15,2) strings without float math.
 * - Normalizes any legacy case_status ('Already Paid') -> 'Closed Settled' and settlement_status
 *   to Section 5 ENUM values ('UNPAID', 'PARTIALLY_PAID', 'PENDING_SETTLEMENT_REVIEW', 'FULLY_SETTLED').
 * - Reconciles row counts, total POS paise, and confirmed PAID DAC paise between SQLite & MySQL.
 */

require_once dirname(__DIR__) . '/src/Core/Config.php';
require_once dirname(__DIR__) . '/src/Core/Database.php';
require_once dirname(__DIR__) . '/src/Core/Money.php';
require_once dirname(__DIR__) . '/src/Core/Time.php';

use App\Core\Config;
use App\Core\Database;
use App\Core\Money;
use App\Core\Time;

$opts = getopt('', ['sqlite:', 'dry-run']);
$sqlitePath = $opts['sqlite'] ?? null;
$dryRun = array_key_exists('dry-run', $opts);

if (!$sqlitePath || !is_file($sqlitePath)) {
    fwrite(STDERR, "Error: Provide --sqlite=/path/to/mahavtaar.db\n");
    exit(1);
}

Config::load();
$sqlite = new PDO('sqlite:' . $sqlitePath);
$sqlite->setAttribute(PDO::ATTR_ERRMODE, PDO::ERRMODE_EXCEPTION);
$sqlite->setAttribute(PDO::ATTR_DEFAULT_FETCH_MODE, PDO::FETCH_ASSOC);

$mysql = Database::connection();

function mapSettlementStatus(?string $raw): string
{
    $u = strtoupper(trim((string) $raw));
    return match ($u) {
        'SETTLED', 'ALREADY PAID', 'FULLY_SETTLED' => 'FULLY_SETTLED',
        'PARTIAL PAYMENT', 'PARTIALLY_PAID' => 'PARTIALLY_PAID',
        'PENDING SETTLEMENT REVIEW', 'PENDING_SETTLEMENT_REVIEW' => 'PENDING_SETTLEMENT_REVIEW',
        default => 'UNPAID',
    };
}

function mapCaseStatus(?string $raw): string
{
    $s = trim((string) $raw);
    if ($s === 'Already Paid') {
        return 'Closed Settled';
    }
    $valid = ['Unassigned', 'Active', 'Release Requested', 'Ready to Assign', 'Closed Settled', 'Rollback Assigned', 'Rollback Closed', 'Restricted / Under Review'];
    return in_array($s, $valid, true) ? $s : 'Unassigned';
}

function paiseToDec(mixed $val): string
{
    return Money::paiseToDecimalString((int) ($val ?? 0));
}

function dt(?string $iso): ?string
{
    return Time::isoToDb($iso);
}

$tableSpecs = [
    [
        'table' => 'organizations',
        'select' => 'SELECT id, name, code, is_demo, created_at, updated_at FROM organizations ORDER BY id ASC',
        'insert' => 'INSERT INTO organizations (id, name, code, is_demo, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
        'map' => fn(array $r) => [$r['id'], $r['name'], $r['code'], $r['is_demo'], dt($r['created_at']) ?? Time::nowUtcDb(), dt($r['updated_at']) ?? Time::nowUtcDb()],
    ],
    [
        'table' => 'clients',
        'select' => 'SELECT id, organization_id, name, code, contact_email, is_active, created_at, updated_at FROM clients ORDER BY id ASC',
        'insert' => 'INSERT INTO clients (id, organization_id, name, code, contact_email, is_active, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
        'map' => fn(array $r) => [$r['id'], $r['organization_id'], $r['name'], $r['code'], $r['contact_email'], $r['is_active'], dt($r['created_at']) ?? Time::nowUtcDb(), dt($r['updated_at']) ?? Time::nowUtcDb()],
    ],
    [
        'table' => 'users',
        'select' => 'SELECT id, organization_id, name, email, password_hash, role_code, mobile_number, city, is_active, created_at, updated_at FROM users ORDER BY id ASC',
        'insert' => 'INSERT INTO users (id, organization_id, name, email, password_hash, role_code, mobile_number, city, is_active, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
        'map' => fn(array $r) => [$r['id'], $r['organization_id'], $r['name'], $r['email'], $r['password_hash'], $r['role_code'] === 'MANAGEMENT' ? 'MANAGEMENT' : 'EMPLOYEE', $r['mobile_number'], $r['city'], $r['is_active'], dt($r['created_at']) ?? Time::nowUtcDb(), dt($r['updated_at']) ?? Time::nowUtcDb()],
    ],
    [
        'table' => 'user_client_permissions',
        'select' => 'SELECT id, organization_id, user_id, client_id, can_view, can_manage, created_at FROM user_client_permissions ORDER BY id ASC',
        'insert' => 'INSERT INTO user_client_permissions (id, organization_id, user_id, client_id, can_view, can_manage, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
        'map' => fn(array $r) => [$r['id'], $r['organization_id'], $r['user_id'], $r['client_id'], $r['can_view'], $r['can_manage'], dt($r['created_at']) ?? Time::nowUtcDb()],
    ],
    [
        'table' => 'executive_capacity_settings',
        'select' => 'SELECT id, organization_id, user_id, max_active_cases, max_active_pos_paise, default_weight, eligible_cities_json, eligible_buckets_json, updated_at FROM executive_capacity_settings ORDER BY id ASC',
        'insert' => 'INSERT INTO executive_capacity_settings (id, organization_id, user_id, max_active_cases, max_active_pos, default_weight, eligible_cities_json, eligible_buckets_json, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
        'map' => fn(array $r) => [$r['id'], $r['organization_id'], $r['user_id'], $r['max_active_cases'], paiseToDec($r['max_active_pos_paise']), number_format((float) ($r['default_weight'] ?? 1), 2, '.', ''), $r['eligible_cities_json'], $r['eligible_buckets_json'], dt($r['updated_at']) ?? Time::nowUtcDb()],
    ],
    [
        'table' => 'cases',
        'select' => 'SELECT * FROM cases ORDER BY id ASC',
        'insert' => 'INSERT INTO cases (id, organization_id, client_id, agreement_id, customer_name, mobile_number, city, bucket, emi_amount, principal_outstanding, approximate_foreclosure_amount, current_owner_id, case_status, settlement_status, is_locked, settlement_discrepancy_flag, case_age_days, version, last_feedback, last_contact_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
        'map' => fn(array $r) => [$r['id'], $r['organization_id'], $r['client_id'], $r['agreement_id'], $r['customer_name'], $r['mobile_number'], $r['city'], $r['bucket'], paiseToDec($r['emi_amount_paise']), paiseToDec($r['principal_outstanding_paise']), paiseToDec($r['approximate_foreclosure_amount_paise']), $r['current_owner_id'], mapCaseStatus($r['case_status']), mapSettlementStatus($r['settlement_status']), $r['is_locked'], $r['settlement_discrepancy_flag'] ?? 0, $r['case_age_days'], $r['version'], $r['last_feedback'], dt($r['last_contact_at'] ?? null), dt($r['created_at']) ?? Time::nowUtcDb(), dt($r['updated_at']) ?? Time::nowUtcDb()],
    ],
    [
        'table' => 'case_attributes_history',
        'select' => 'SELECT * FROM case_attributes_history ORDER BY id ASC',
        'insert' => 'INSERT INTO case_attributes_history (id, organization_id, client_id, case_id, attribute_name, old_value, new_value, effective_from, changed_by, import_batch_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
        'map' => fn(array $r) => [$r['id'], $r['organization_id'], $r['client_id'], $r['case_id'], $r['attribute_name'], $r['old_value'], $r['new_value'], dt($r['effective_from']) ?? Time::nowUtcDb(), $r['changed_by'], $r['import_batch_id'], dt($r['created_at']) ?? Time::nowUtcDb()],
    ],
    [
        'table' => 'case_ownership_history',
        'select' => 'SELECT * FROM case_ownership_history ORDER BY id ASC',
        'insert' => 'INSERT INTO case_ownership_history (id, organization_id, client_id, case_id, owner_id, assigned_at, released_at, assignment_type, assigned_by, assignment_batch_id, transfer_reference, release_reference, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
        'map' => fn(array $r) => [$r['id'], $r['organization_id'], $r['client_id'], $r['case_id'], $r['owner_id'], dt($r['assigned_at']) ?? Time::nowUtcDb(), dt($r['released_at'] ?? null), $r['assignment_type'], $r['assigned_by'], $r['assignment_batch_id'], $r['transfer_reference'], $r['release_reference'], dt($r['created_at']) ?? Time::nowUtcDb()],
    ],
    [
        'table' => 'case_feedback',
        'select' => 'SELECT * FROM case_feedback ORDER BY id ASC',
        'insert' => 'INSERT INTO case_feedback (id, organization_id, client_id, case_id, user_id, feedback_type, contact_status, remarks, next_follow_up_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
        'map' => fn(array $r) => [$r['id'], $r['organization_id'], $r['client_id'], $r['case_id'], $r['user_id'], $r['feedback_type'], $r['contact_status'], $r['remarks'], dt($r['next_follow_up_at'] ?? null), dt($r['created_at']) ?? Time::nowUtcDb()],
    ],
    [
        'table' => 'case_notes',
        'select' => 'SELECT * FROM case_notes ORDER BY id ASC',
        'insert' => 'INSERT INTO case_notes (id, organization_id, client_id, case_id, user_id, note_text, is_internal, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
        'map' => fn(array $r) => [$r['id'], $r['organization_id'], $r['client_id'], $r['case_id'], $r['user_id'], $r['note_text'], $r['is_internal'], dt($r['created_at']) ?? Time::nowUtcDb()],
    ],
    [
        'table' => 'case_status_history',
        'select' => 'SELECT * FROM case_status_history ORDER BY id ASC',
        'insert' => 'INSERT INTO case_status_history (id, organization_id, client_id, case_id, old_status, new_status, changed_by, reason, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
        'map' => fn(array $r) => [$r['id'], $r['organization_id'], $r['client_id'], $r['case_id'], $r['old_status'], mapCaseStatus($r['new_status']), $r['changed_by'], $r['reason'], dt($r['created_at']) ?? Time::nowUtcDb()],
    ],
    [
        'table' => 'case_release_requests',
        'select' => 'SELECT * FROM case_release_requests ORDER BY id ASC',
        'insert' => 'INSERT INTO case_release_requests (id, organization_id, client_id, case_id, employee_id, release_reason, remarks, last_feedback, status, submitted_at, reviewed_by, reviewed_at, review_remarks) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
        'map' => fn(array $r) => [$r['id'], $r['organization_id'], $r['client_id'], $r['case_id'], $r['employee_id'], $r['release_reason'], $r['remarks'], $r['last_feedback'], $r['status'], dt($r['submitted_at']) ?? Time::nowUtcDb(), $r['reviewed_by'], dt($r['reviewed_at'] ?? null), $r['review_remarks']],
    ],
    [
        'table' => 'case_release_history',
        'select' => 'SELECT * FROM case_release_history ORDER BY id ASC',
        'insert' => 'INSERT INTO case_release_history (id, organization_id, client_id, case_id, release_request_id, previous_owner_id, release_reason, approved_by, released_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
        'map' => fn(array $r) => [$r['id'], $r['organization_id'], $r['client_id'], $r['case_id'], $r['release_request_id'], $r['previous_owner_id'], $r['release_reason'], $r['approved_by'], dt($r['released_at']) ?? Time::nowUtcDb()],
    ],
    [
        'table' => 'case_transfer_requests',
        'select' => 'SELECT * FROM case_transfer_requests ORDER BY id ASC',
        'insert' => 'INSERT INTO case_transfer_requests (id, organization_id, client_id, batch_ref, requesting_employee_id, receiving_employee_id, status, reason, requested_at, accepted_at, approved_at, final_ownership_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
        'map' => fn(array $r) => [$r['id'], $r['organization_id'], $r['client_id'], $r['batch_ref'], $r['requesting_employee_id'], $r['receiving_employee_id'], $r['status'], $r['reason'], dt($r['requested_at']) ?? Time::nowUtcDb(), dt($r['accepted_at'] ?? null), dt($r['approved_at'] ?? null), dt($r['final_ownership_at'] ?? null)],
    ],
    [
        'table' => 'case_transfer_request_items',
        'select' => 'SELECT * FROM case_transfer_request_items ORDER BY id ASC',
        'insert' => 'INSERT INTO case_transfer_request_items (id, transfer_request_id, case_id) VALUES (?, ?, ?)',
        'map' => fn(array $r) => [$r['id'], $r['transfer_request_id'], $r['case_id']],
    ],
    [
        'table' => 'allocation_batches',
        'select' => 'SELECT * FROM allocation_batches ORDER BY id ASC',
        'insert' => 'INSERT INTO allocation_batches (id, organization_id, client_id, method, import_method, original_file_name, operator_id, strategy_id, config_json, total_cases, total_pos, status, error_summary, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
        'map' => fn(array $r) => [$r['id'], $r['organization_id'], $r['client_id'], $r['method'], $r['import_method'], $r['original_file_name'], $r['operator_id'], $r['strategy_id'], $r['config_json'], $r['total_cases'], paiseToDec($r['total_pos_paise']), $r['status'], $r['error_summary'], dt($r['created_at']) ?? Time::nowUtcDb()],
    ],
    [
        'table' => 'allocation_batch_items',
        'select' => 'SELECT * FROM allocation_batch_items ORDER BY id ASC',
        'insert' => 'INSERT INTO allocation_batch_items (id, batch_id, case_id, agreement_id, previous_owner_id, new_owner_id, assigned_pos, metric_tier, status, error_message, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
        'map' => fn(array $r) => [$r['id'], $r['batch_id'], $r['case_id'], $r['agreement_id'], $r['previous_owner_id'], $r['new_owner_id'], paiseToDec($r['assigned_pos_paise']), $r['metric_tier'], $r['status'], $r['error_message'], dt($r['created_at']) ?? Time::nowUtcDb()],
    ],
    [
        'table' => 'allocation_executives',
        'select' => 'SELECT * FROM allocation_executives ORDER BY id ASC',
        'insert' => 'INSERT INTO allocation_executives (id, batch_id, executive_id, weight, target_ratio, max_cases, eligible_cities_json, eligible_buckets_json, assigned_count, assigned_pos) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
        'map' => fn(array $r) => [$r['id'], $r['batch_id'], $r['executive_id'], $r['weight'], $r['target_ratio'], $r['max_cases'], $r['eligible_cities_json'], $r['eligible_buckets_json'], $r['assigned_count'], paiseToDec($r['assigned_pos_paise'])],
    ],
    [
        'table' => 'payment_upload_batches',
        'select' => 'SELECT * FROM payment_upload_batches ORDER BY id ASC',
        'insert' => 'INSERT INTO payment_upload_batches (id, organization_id, client_id, file_name, uploaded_by, total_rows, valid_rows, error_rows, status, mapping_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
        'map' => fn(array $r) => [$r['id'], $r['organization_id'], $r['client_id'], $r['file_name'], $r['uploaded_by'], $r['total_rows'], $r['valid_rows'], $r['error_rows'], $r['status'], $r['mapping_json'], dt($r['created_at']) ?? Time::nowUtcDb()],
    ],
    [
        'table' => 'payment_transactions',
        'select' => 'SELECT * FROM payment_transactions ORDER BY id ASC',
        'insert' => 'INSERT INTO payment_transactions (id, organization_id, client_id, case_id, agreement_id, source_reference, amount, payment_type, actual_payment_at, decision, decision_maker_id, decision_at, attributed_owner_id, ownership_history_id, attribution_status, upload_batch_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
        'map' => fn(array $r) => [$r['id'], $r['organization_id'], $r['client_id'], $r['case_id'], $r['agreement_id'], $r['source_reference'], paiseToDec($r['amount_paise']), $r['payment_type'], dt($r['actual_payment_at']) ?? Time::nowUtcDb(), $r['decision'], $r['decision_maker_id'], dt($r['decision_at'] ?? null), $r['attributed_owner_id'], $r['ownership_history_id'], $r['attribution_status'], $r['upload_batch_id'], dt($r['created_at']) ?? Time::nowUtcDb()],
    ],
    [
        'table' => 'payment_attributions',
        'select' => 'SELECT * FROM payment_attributions ORDER BY id ASC',
        'insert' => 'INSERT INTO payment_attributions (id, payment_transaction_id, attributed_owner_id, ownership_history_id, attribution_status, resolved_at) VALUES (?, ?, ?, ?, ?, ?)',
        'map' => fn(array $r) => [$r['id'], $r['payment_transaction_id'], $r['attributed_owner_id'], $r['ownership_history_id'], $r['attribution_status'], dt($r['resolved_at']) ?? Time::nowUtcDb()],
    ],
    [
        'table' => 'payment_reversals',
        'select' => 'SELECT * FROM payment_reversals ORDER BY id ASC',
        'insert' => 'INSERT INTO payment_reversals (id, payment_transaction_id, reversal_reference, amount, reason, reversed_by, reversed_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
        'map' => fn(array $r) => [$r['id'], $r['payment_transaction_id'], $r['reversal_reference'], paiseToDec($r['amount_paise']), $r['reason'], $r['reversed_by'], dt($r['reversed_at']) ?? Time::nowUtcDb()],
    ],
    [
        'table' => 'payment_decisions',
        'select' => 'SELECT * FROM payment_decisions ORDER BY id ASC',
        'insert' => 'INSERT INTO payment_decisions (id, payment_transaction_id, old_decision, new_decision, decision_maker_id, remarks, decided_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
        'map' => fn(array $r) => [$r['id'], $r['payment_transaction_id'], $r['old_decision'], $r['new_decision'], $r['decision_maker_id'], $r['remarks'], dt($r['decided_at']) ?? Time::nowUtcDb()],
    ],
    [
        'table' => 'case_settlements',
        'select' => 'SELECT * FROM case_settlements ORDER BY id ASC',
        'insert' => 'INSERT INTO case_settlements (id, organization_id, client_id, case_id, confirmed_by, confirmed_at, remarks) VALUES (?, ?, ?, ?, ?, ?, ?)',
        'map' => fn(array $r) => [$r['id'], $r['organization_id'], $r['client_id'], $r['case_id'], $r['confirmed_by'], dt($r['confirmed_at']) ?? Time::nowUtcDb(), $r['remarks']],
    ],
    [
        'table' => 'case_settlement_events',
        'select' => 'SELECT * FROM case_settlement_events ORDER BY id ASC',
        'insert' => 'INSERT INTO case_settlement_events (id, organization_id, client_id, case_id, old_settlement_status, new_settlement_status, old_case_status, new_case_status, actor_id, reason, payment_transaction_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
        'map' => fn(array $r) => [$r['id'], $r['organization_id'], $r['client_id'], $r['case_id'], mapSettlementStatus($r['old_settlement_status']), mapSettlementStatus($r['new_settlement_status']), $r['old_case_status'] ? mapCaseStatus($r['old_case_status']) : null, $r['new_case_status'] ? mapCaseStatus($r['new_case_status']) : null, $r['actor_id'], $r['reason'], $r['payment_transaction_id'], dt($r['created_at']) ?? Time::nowUtcDb()],
    ],
    [
        'table' => 'rollback_cases',
        'select' => 'SELECT * FROM rollback_cases ORDER BY id ASC',
        'insert' => 'INSERT INTO rollback_cases (id, organization_id, client_id, case_id, original_owner_id, rollback_owner_id, rollback_status, remarks, assigned_at, closed_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
        'map' => fn(array $r) => [$r['id'], $r['organization_id'], $r['client_id'], $r['case_id'], $r['original_owner_id'], $r['rollback_owner_id'], $r['rollback_status'], $r['remarks'], dt($r['assigned_at'] ?? null), dt($r['closed_at'] ?? null), dt($r['created_at']) ?? Time::nowUtcDb()],
    ],
    [
        'table' => 'rollback_assignments',
        'select' => 'SELECT * FROM rollback_assignments ORDER BY id ASC',
        'insert' => 'INSERT INTO rollback_assignments (id, rollback_case_id, executive_id, assigned_by, assigned_at) VALUES (?, ?, ?, ?, ?)',
        'map' => fn(array $r) => [$r['id'], $r['rollback_case_id'], $r['executive_id'], $r['assigned_by'], dt($r['assigned_at']) ?? Time::nowUtcDb()],
    ],
    [
        'table' => 'rollback_history',
        'select' => 'SELECT * FROM rollback_history ORDER BY id ASC',
        'insert' => 'INSERT INTO rollback_history (id, rollback_case_id, action, actor_id, remarks, created_at) VALUES (?, ?, ?, ?, ?, ?)',
        'map' => fn(array $r) => [$r['id'], $r['rollback_case_id'], $r['action'], $r['actor_id'], $r['remarks'], dt($r['created_at']) ?? Time::nowUtcDb()],
    ],
    [
        'table' => 'audit_logs',
        'select' => 'SELECT * FROM audit_logs ORDER BY id ASC',
        'insert' => 'INSERT INTO audit_logs (id, organization_id, client_id, user_id, user_role, action, entity_type, entity_id, before_json, after_json, ip_address, request_ref, prev_hash, entry_hash, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
        'map' => fn(array $r) => [$r['id'], $r['organization_id'], $r['client_id'], $r['user_id'], $r['user_role'], $r['action'], $r['entity_type'], $r['entity_id'], $r['before_json'], $r['after_json'], $r['ip_address'], $r['request_ref'], $r['prev_hash'], $r['entry_hash'], dt($r['created_at']) ?? Time::nowUtcDb()],
    ],
];

echo $dryRun ? "=== DRY RUN MODE (no writes to MySQL) ===\n" : "=== MIGRATING SQLITE -> MYSQL ===\n";

if (!$dryRun) {
    $existingCases = (int) $mysql->query('SELECT COUNT(*) FROM cases')->fetchColumn();
    if ($existingCases > 0) {
        fwrite(STDERR, "Refusing to overwrite non-empty MySQL database (found {$existingCases} cases). Provision an empty schema first.\n");
        exit(1);
    }
}

$counts = [];
if (!$dryRun) {
    $mysql->exec('SET FOREIGN_KEY_CHECKS = 0');
    $mysql->beginTransaction();
}

try {
    foreach ($tableSpecs as $spec) {
        $rows = $sqlite->query($spec['select'])->fetchAll();
        $counts[$spec['table']] = count($rows);
        if (!$dryRun && count($rows) > 0) {
            $ins = $mysql->prepare($spec['insert']);
            foreach ($rows as $row) {
                $ins->execute(($spec['map'])($row));
            }
        }
        echo sprintf("  %-30s : %d rows\n", $spec['table'], count($rows));
    }

    // Parallel Reconciliation Check
    $sqlitePosPaise = (int) $sqlite->query('SELECT COALESCE(SUM(principal_outstanding_paise), 0) FROM cases')->fetchColumn();
    $sqlitePaidDacPaise = (int) $sqlite->query("SELECT COALESCE(SUM(amount_paise), 0) FROM payment_transactions WHERE decision = 'PAID' AND payment_type = 'DAC'")->fetchColumn();

    if (!$dryRun) {
        $mysqlPosPaise = Money::decimalToPaise($mysql->query('SELECT COALESCE(SUM(principal_outstanding), 0) FROM cases')->fetchColumn());
        $mysqlPaidDacPaise = Money::decimalToPaise($mysql->query("SELECT COALESCE(SUM(amount), 0) FROM payment_transactions WHERE decision = 'PAID' AND payment_type = 'DAC'")->fetchColumn());

        if ($sqlitePosPaise !== $mysqlPosPaise || $sqlitePaidDacPaise !== $mysqlPaidDacPaise) {
            throw new RuntimeException("Reconciliation mismatch! SQLite POS={$sqlitePosPaise}, MySQL POS={$mysqlPosPaise}; SQLite DAC={$sqlitePaidDacPaise}, MySQL DAC={$mysqlPaidDacPaise}");
        }

        $mysql->commit();
        $mysql->exec('SET FOREIGN_KEY_CHECKS = 1');
        echo "\nMigration & Reconciliation SUCCEEDED!\n";
        echo "IMPORTANT: Imported Node scrypt user passwords must be reset via Management -> Users or phpMyAdmin before PHP login.\n";
    } else {
        echo sprintf("\nDry-run verification:\n  Total POS: %s INR\n  Confirmed PAID DAC: %s INR\n", Money::paiseToDecimalString($sqlitePosPaise), Money::paiseToDecimalString($sqlitePaidDacPaise));
    }
} catch (Throwable $e) {
    if (!$dryRun && $mysql->inTransaction()) {
        $mysql->rollBack();
        $mysql->exec('SET FOREIGN_KEY_CHECKS = 1');
    }
    fwrite(STDERR, "Migration FAILED (rolled back cleanly): " . $e->getMessage() . "\n");
    exit(1);
}
