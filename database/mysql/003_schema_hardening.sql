-- ============================================================================
-- MAHAVTAAR INTELLIGENT CASE MANAGER
-- MySQL 8 / MariaDB Production Schema Hardening Migration (003_schema_hardening.sql)
-- Upgrades existing databases from 001_schema.sql to Section 5 normalized enums,
-- active-owner guard constraints, settlement events, and tamper-evident audit hashes.
-- ============================================================================

SET NAMES utf8mb4;
SET time_zone = '+00:00';

-- 1. Hash-chained audit logs
ALTER TABLE audit_logs
  ADD COLUMN IF NOT EXISTS prev_hash CHAR(64) NULL AFTER request_ref,
  ADD COLUMN IF NOT EXISTS entry_hash CHAR(64) NULL AFTER prev_hash;

-- 2. Section 5 Settlement & Case Status Normalization + Discrepancy Flag
ALTER TABLE cases
  MODIFY COLUMN case_status ENUM(
    'Unassigned',
    'Active',
    'Release Requested',
    'Ready to Assign',
    'Already Paid',
    'Closed Settled',
    'Rollback Assigned',
    'Rollback Closed',
    'Restricted / Under Review'
  ) NOT NULL DEFAULT 'Unassigned',
  MODIFY COLUMN settlement_status ENUM(
    'Unsettled',
    'Partial Payment',
    'Pending Settlement Review',
    'Settled',
    'UNPAID',
    'PARTIALLY_PAID',
    'PENDING_SETTLEMENT_REVIEW',
    'FULLY_SETTLED'
  ) NOT NULL DEFAULT 'UNPAID',
  ADD COLUMN IF NOT EXISTS settlement_discrepancy_flag TINYINT(1) NOT NULL DEFAULT 0 AFTER is_locked;

UPDATE cases SET case_status = 'Closed Settled' WHERE case_status = 'Already Paid';
UPDATE cases SET settlement_status = 'UNPAID' WHERE settlement_status = 'Unsettled';
UPDATE cases SET settlement_status = 'PARTIALLY_PAID' WHERE settlement_status = 'Partial Payment';
UPDATE cases SET settlement_status = 'PENDING_SETTLEMENT_REVIEW' WHERE settlement_status = 'Pending Settlement Review';
UPDATE cases SET settlement_status = 'FULLY_SETTLED' WHERE settlement_status = 'Settled';

ALTER TABLE cases
  MODIFY COLUMN case_status ENUM(
    'Unassigned',
    'Active',
    'Release Requested',
    'Ready to Assign',
    'Closed Settled',
    'Rollback Assigned',
    'Rollback Closed',
    'Restricted / Under Review'
  ) NOT NULL DEFAULT 'Unassigned',
  MODIFY COLUMN settlement_status ENUM(
    'UNPAID',
    'PARTIALLY_PAID',
    'PENDING_SETTLEMENT_REVIEW',
    'FULLY_SETTLED'
  ) NOT NULL DEFAULT 'UNPAID';

-- 3. Composite Attribute Lookup Index
ALTER TABLE case_attributes_history
  ADD INDEX IF NOT EXISTS idx_attr_hist_lookup (case_id, attribute_name, effective_from, id);

-- 4. Single Active Owner Guard on Ownership History
ALTER TABLE case_ownership_history
  ADD COLUMN IF NOT EXISTS active_period_guard TINYINT GENERATED ALWAYS AS (
    CASE WHEN released_at IS NULL THEN 1 ELSE NULL END
  ) VIRTUAL,
  ADD UNIQUE INDEX IF NOT EXISTS uq_coh_single_active_owner (case_id, active_period_guard);

-- 5. Allocation Batch Errors Table
CREATE TABLE IF NOT EXISTS allocation_batch_errors (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  batch_id BIGINT UNSIGNED NOT NULL,
  row_number INT NULL,
  agreement_id VARCHAR(120) NULL,
  error_message TEXT NOT NULL,
  raw_json JSON NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  CONSTRAINT fk_abe_batch FOREIGN KEY (batch_id) REFERENCES allocation_batches(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 6. Settlement Downgrade / Change Audit Trail
CREATE TABLE IF NOT EXISTS case_settlement_events (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  organization_id BIGINT UNSIGNED NOT NULL,
  client_id BIGINT UNSIGNED NOT NULL,
  case_id BIGINT UNSIGNED NOT NULL,
  old_settlement_status VARCHAR(40) NOT NULL,
  new_settlement_status VARCHAR(40) NOT NULL,
  old_case_status VARCHAR(64) NULL,
  new_case_status VARCHAR(64) NULL,
  actor_id BIGINT UNSIGNED NOT NULL,
  reason TEXT NOT NULL,
  payment_transaction_id BIGINT UNSIGNED NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  CONSTRAINT fk_cse_case FOREIGN KEY (case_id) REFERENCES cases(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
