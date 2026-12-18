import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const DATA_DIR = path.resolve(process.cwd(), 'data');
if (!fs.existsSync(DATA_DIR)) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}

const DB_PATH = path.join(DATA_DIR, 'mahavtaar.db');
export const db = new DatabaseSync(DB_PATH);

export function getUploadsBaseDir(): string {
  const dir = path.resolve(process.cwd(), 'data', 'uploads');
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  return dir;
}

db.exec('PRAGMA journal_mode = WAL;');
db.exec('PRAGMA foreign_keys = ON;');
db.exec('PRAGMA busy_timeout = 5000;');

export function nowUtcIso(): string {
  return new Date().toISOString();
}

/**
 * Parses a decimal string or number (e.g. "15420.50" or "₹15,420.50")
 * into exact integer paise without IEEE-754 floating-point drift.
 */
export function parseAmountToPaise(raw: unknown): number | null {
  if (raw === null || raw === undefined) return null;
  const cleaned = String(raw).replace(/[₹,\s]/g, '').trim();
  if (!cleaned) return null;
  if (!/^\d+(\.\d+)?$/.test(cleaned)) return null;

  const [wholePart, fracPart = ''] = cleaned.split('.');
  if (fracPart.length > 2) return null;

  const paddedFrac = fracPart.padEnd(2, '0');
  const paiseBig = BigInt(wholePart) * 100n + BigInt(paddedFrac);
  if (paiseBig < 0n || paiseBig > BigInt(Number.MAX_SAFE_INTEGER)) return null;
  return Number(paiseBig);
}

export function paiseToRupees(paise: number): number {
  return Number((paise / 100).toFixed(2));
}

let inTransaction = false;

export function withTransaction<T>(fn: () => T): T {
  if (inTransaction) {
    return fn();
  }
  db.exec('BEGIN IMMEDIATE;');
  inTransaction = true;
  try {
    const result = fn();
    db.exec('COMMIT;');
    return result;
  } catch (error) {
    try {
      db.exec('ROLLBACK;');
    } catch {
      // ignore rollback errors
    }
    throw error;
  } finally {
    inTransaction = false;
  }
}

export function initSchema(): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS organizations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      code TEXT NOT NULL UNIQUE,
      is_demo INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS roles (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      code TEXT NOT NULL UNIQUE CHECK (code IN ('MANAGEMENT', 'EMPLOYEE')),
      name TEXT NOT NULL,
      description TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS permissions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      code TEXT NOT NULL UNIQUE,
      description TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS clients (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      organization_id INTEGER NOT NULL REFERENCES organizations(id),
      name TEXT NOT NULL,
      code TEXT NOT NULL,
      contact_email TEXT,
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE (organization_id, code)
    );

    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      organization_id INTEGER NOT NULL REFERENCES organizations(id),
      name TEXT NOT NULL,
      email TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      role_code TEXT NOT NULL CHECK (role_code IN ('MANAGEMENT', 'EMPLOYEE')),
      mobile_number TEXT,
      city TEXT,
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_users_org_role ON users(organization_id, role_code, is_active);

    CREATE TABLE IF NOT EXISTS user_sessions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      token_hash TEXT NOT NULL UNIQUE,
      expires_at TEXT NOT NULL,
      ip_address TEXT,
      user_agent TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS user_client_permissions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      organization_id INTEGER NOT NULL REFERENCES organizations(id),
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      client_id INTEGER NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
      can_view INTEGER NOT NULL DEFAULT 1,
      can_manage INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      UNIQUE (user_id, client_id)
    );

    CREATE TABLE IF NOT EXISTS audit_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      organization_id INTEGER NOT NULL,
      client_id INTEGER,
      user_id INTEGER,
      user_role TEXT,
      action TEXT NOT NULL,
      entity_type TEXT NOT NULL,
      entity_id TEXT,
      before_json TEXT,
      after_json TEXT,
      ip_address TEXT,
      request_ref TEXT,
      prev_hash TEXT,
      entry_hash TEXT,
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_audit_org_created ON audit_logs(organization_id, created_at DESC);

    CREATE TABLE IF NOT EXISTS cases (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      organization_id INTEGER NOT NULL REFERENCES organizations(id),
      client_id INTEGER NOT NULL REFERENCES clients(id),
      agreement_id TEXT NOT NULL,
      customer_name TEXT NOT NULL,
      mobile_number TEXT,
      city TEXT,
      bucket TEXT,
      emi_amount_paise INTEGER NOT NULL DEFAULT 0,
      principal_outstanding_paise INTEGER NOT NULL DEFAULT 0,
      approximate_foreclosure_amount_paise INTEGER NOT NULL DEFAULT 0,
      current_owner_id INTEGER REFERENCES users(id),
      case_status TEXT NOT NULL DEFAULT 'Unassigned' CHECK (case_status IN (
        'Unassigned', 'Active', 'Release Requested', 'Ready to Assign',
        'Closed Settled', 'Rollback Assigned', 'Rollback Closed', 'Restricted / Under Review'
      )),
      settlement_status TEXT NOT NULL DEFAULT 'UNPAID' CHECK (settlement_status IN (
        'UNPAID', 'PARTIALLY_PAID', 'PENDING_SETTLEMENT_REVIEW', 'FULLY_SETTLED'
      )),
      is_locked INTEGER NOT NULL DEFAULT 0,
      settlement_discrepancy_flag INTEGER NOT NULL DEFAULT 0,
      case_age_days INTEGER NOT NULL DEFAULT 0,
      version INTEGER NOT NULL DEFAULT 1,
      last_feedback TEXT,
      last_contact_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE (organization_id, client_id, agreement_id)
    );

    CREATE INDEX IF NOT EXISTS idx_cases_scope ON cases(organization_id, client_id, case_status, bucket, city);
    CREATE INDEX IF NOT EXISTS idx_cases_owner ON cases(current_owner_id, case_status);

    CREATE TABLE IF NOT EXISTS case_attributes_history (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      organization_id INTEGER NOT NULL,
      client_id INTEGER NOT NULL,
      case_id INTEGER NOT NULL REFERENCES cases(id) ON DELETE CASCADE,
      attribute_name TEXT NOT NULL,
      old_value TEXT,
      new_value TEXT,
      effective_from TEXT NOT NULL,
      changed_by INTEGER,
      import_batch_id INTEGER,
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_attr_hist_case ON case_attributes_history(case_id, effective_from DESC);
    CREATE INDEX IF NOT EXISTS idx_attr_hist_lookup ON case_attributes_history(case_id, attribute_name, effective_from DESC, id DESC);

    CREATE TABLE IF NOT EXISTS case_feedback (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      organization_id INTEGER NOT NULL,
      client_id INTEGER NOT NULL,
      case_id INTEGER NOT NULL REFERENCES cases(id) ON DELETE CASCADE,
      user_id INTEGER NOT NULL REFERENCES users(id),
      feedback_type TEXT NOT NULL,
      contact_status TEXT,
      remarks TEXT NOT NULL,
      next_follow_up_at TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS case_status_history (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      organization_id INTEGER NOT NULL,
      client_id INTEGER NOT NULL,
      case_id INTEGER NOT NULL REFERENCES cases(id) ON DELETE CASCADE,
      old_status TEXT,
      new_status TEXT NOT NULL,
      changed_by INTEGER,
      reason TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS case_documents (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      organization_id INTEGER NOT NULL,
      client_id INTEGER NOT NULL,
      case_id INTEGER NOT NULL REFERENCES cases(id) ON DELETE CASCADE,
      document_name TEXT NOT NULL,
      document_type TEXT NOT NULL,
      storage_path TEXT NOT NULL,
      uploaded_by INTEGER NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS case_notes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      organization_id INTEGER NOT NULL,
      client_id INTEGER NOT NULL,
      case_id INTEGER NOT NULL REFERENCES cases(id) ON DELETE CASCADE,
      user_id INTEGER NOT NULL,
      note_text TEXT NOT NULL,
      is_internal INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS case_ownership_history (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      organization_id INTEGER NOT NULL,
      client_id INTEGER NOT NULL,
      case_id INTEGER NOT NULL REFERENCES cases(id) ON DELETE CASCADE,
      owner_id INTEGER NOT NULL REFERENCES users(id),
      assigned_at TEXT NOT NULL,
      released_at TEXT,
      assignment_type TEXT NOT NULL,
      assigned_by INTEGER NOT NULL,
      assignment_batch_id INTEGER,
      transfer_reference TEXT,
      release_reference TEXT,
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_ownership_interval ON case_ownership_history(case_id, assigned_at, released_at);
    CREATE INDEX IF NOT EXISTS idx_ownership_owner ON case_ownership_history(owner_id, released_at);
    CREATE UNIQUE INDEX IF NOT EXISTS uq_coh_single_active_owner ON case_ownership_history(case_id) WHERE released_at IS NULL;

    CREATE TABLE IF NOT EXISTS case_release_requests (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      organization_id INTEGER NOT NULL,
      client_id INTEGER NOT NULL,
      case_id INTEGER NOT NULL REFERENCES cases(id),
      employee_id INTEGER NOT NULL,
      release_reason TEXT NOT NULL,
      remarks TEXT NOT NULL,
      last_feedback TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'PENDING',
      submitted_at TEXT NOT NULL,
      reviewed_by INTEGER,
      reviewed_at TEXT,
      review_remarks TEXT
    );

    CREATE TABLE IF NOT EXISTS case_release_history (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      organization_id INTEGER NOT NULL,
      client_id INTEGER NOT NULL,
      case_id INTEGER NOT NULL,
      release_request_id INTEGER NOT NULL,
      previous_owner_id INTEGER NOT NULL,
      release_reason TEXT NOT NULL,
      approved_by INTEGER NOT NULL,
      released_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS case_transfer_requests (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      organization_id INTEGER NOT NULL,
      client_id INTEGER NOT NULL,
      batch_ref TEXT NOT NULL UNIQUE,
      requesting_employee_id INTEGER NOT NULL,
      receiving_employee_id INTEGER NOT NULL,
      status TEXT NOT NULL DEFAULT 'PENDING_ACCEPTANCE',
      reason TEXT NOT NULL,
      requested_at TEXT NOT NULL,
      accepted_at TEXT,
      approved_at TEXT,
      final_ownership_at TEXT
    );

    CREATE TABLE IF NOT EXISTS case_transfer_request_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      transfer_request_id INTEGER NOT NULL REFERENCES case_transfer_requests(id) ON DELETE CASCADE,
      case_id INTEGER NOT NULL REFERENCES cases(id) ON DELETE CASCADE,
      UNIQUE (transfer_request_id, case_id)
    );

    CREATE TABLE IF NOT EXISTS allocation_strategies (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      organization_id INTEGER NOT NULL,
      client_id INTEGER,
      name TEXT NOT NULL,
      description TEXT,
      method TEXT NOT NULL,
      config_json TEXT NOT NULL,
      created_by INTEGER NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS allocation_strategy_rules (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      strategy_id INTEGER NOT NULL REFERENCES allocation_strategies(id) ON DELETE CASCADE,
      rule_order INTEGER NOT NULL DEFAULT 1,
      rule_type TEXT NOT NULL,
      rule_config_json TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS allocation_batches (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      organization_id INTEGER NOT NULL,
      client_id INTEGER NOT NULL,
      method TEXT NOT NULL,
      import_method TEXT NOT NULL,
      original_file_name TEXT,
      operator_id INTEGER NOT NULL,
      strategy_id INTEGER,
      config_json TEXT NOT NULL,
      total_cases INTEGER NOT NULL DEFAULT 0,
      total_pos_paise INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'COMMITTED',
      error_summary TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS allocation_batch_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      batch_id INTEGER NOT NULL REFERENCES allocation_batches(id) ON DELETE CASCADE,
      case_id INTEGER NOT NULL,
      agreement_id TEXT NOT NULL,
      previous_owner_id INTEGER,
      new_owner_id INTEGER NOT NULL,
      assigned_pos_paise INTEGER NOT NULL DEFAULT 0,
      metric_tier TEXT,
      status TEXT NOT NULL DEFAULT 'ASSIGNED',
      error_message TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS allocation_batch_errors (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      batch_id INTEGER NOT NULL REFERENCES allocation_batches(id) ON DELETE CASCADE,
      row_number INTEGER,
      agreement_id TEXT,
      error_message TEXT NOT NULL,
      raw_json TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS allocation_executives (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      batch_id INTEGER NOT NULL REFERENCES allocation_batches(id) ON DELETE CASCADE,
      executive_id INTEGER NOT NULL,
      weight REAL,
      target_ratio REAL,
      max_cases INTEGER,
      eligible_cities_json TEXT,
      eligible_buckets_json TEXT,
      assigned_count INTEGER NOT NULL DEFAULT 0,
      assigned_pos_paise INTEGER NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS allocation_preview_results (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      preview_token TEXT NOT NULL UNIQUE,
      organization_id INTEGER NOT NULL,
      client_id INTEGER NOT NULL,
      operator_id INTEGER NOT NULL,
      method TEXT NOT NULL,
      config_json TEXT NOT NULL,
      case_versions_json TEXT NOT NULL,
      summary_json TEXT NOT NULL,
      assignments_json TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS allocation_audit (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      organization_id INTEGER NOT NULL,
      client_id INTEGER NOT NULL,
      batch_id INTEGER NOT NULL,
      operator_id INTEGER NOT NULL,
      action TEXT NOT NULL,
      details_json TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS payment_upload_batches (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      organization_id INTEGER NOT NULL,
      client_id INTEGER NOT NULL,
      file_name TEXT NOT NULL,
      uploaded_by INTEGER NOT NULL,
      total_rows INTEGER NOT NULL DEFAULT 0,
      valid_rows INTEGER NOT NULL DEFAULT 0,
      error_rows INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'COMMITTED',
      mapping_json TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS payment_upload_staged_rows (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      upload_batch_id INTEGER NOT NULL REFERENCES payment_upload_batches(id) ON DELETE CASCADE,
      row_number INTEGER NOT NULL,
      raw_row_json TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS payment_transactions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      organization_id INTEGER NOT NULL,
      client_id INTEGER NOT NULL,
      case_id INTEGER NOT NULL,
      agreement_id TEXT NOT NULL,
      source_reference TEXT NOT NULL,
      amount_paise INTEGER NOT NULL,
      payment_type TEXT NOT NULL CHECK (payment_type IN ('DAC', 'ECS', 'SPECIAL')),
      actual_payment_at TEXT NOT NULL,
      decision TEXT NOT NULL DEFAULT 'PENDING_REVIEW' CHECK (decision IN ('PENDING_REVIEW', 'PAID', 'UNPAID', 'REVERSED')),
      decision_maker_id INTEGER,
      decision_at TEXT,
      attributed_owner_id INTEGER,
      ownership_history_id INTEGER,
      attribution_status TEXT NOT NULL DEFAULT 'UNATTRIBUTED_EXCEPTION',
      upload_batch_id INTEGER,
      created_at TEXT NOT NULL,
      UNIQUE (organization_id, client_id, source_reference)
    );

    CREATE TABLE IF NOT EXISTS payment_attributions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      payment_transaction_id INTEGER NOT NULL,
      attributed_owner_id INTEGER,
      ownership_history_id INTEGER,
      attribution_status TEXT NOT NULL,
      resolved_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS payment_reversals (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      payment_transaction_id INTEGER NOT NULL,
      reversal_reference TEXT NOT NULL,
      amount_paise INTEGER NOT NULL,
      reason TEXT NOT NULL,
      reversed_by INTEGER NOT NULL,
      reversed_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS payment_decisions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      payment_transaction_id INTEGER NOT NULL,
      old_decision TEXT NOT NULL,
      new_decision TEXT NOT NULL,
      decision_maker_id INTEGER NOT NULL,
      remarks TEXT,
      decided_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS payment_import_errors (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      upload_batch_id INTEGER NOT NULL,
      row_number INTEGER NOT NULL,
      raw_row_json TEXT NOT NULL,
      error_message TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS case_settlements (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      organization_id INTEGER NOT NULL,
      client_id INTEGER NOT NULL,
      case_id INTEGER NOT NULL UNIQUE,
      confirmed_by INTEGER NOT NULL,
      confirmed_at TEXT NOT NULL,
      remarks TEXT
    );

    CREATE TABLE IF NOT EXISTS case_settlement_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      organization_id INTEGER NOT NULL,
      client_id INTEGER NOT NULL,
      case_id INTEGER NOT NULL REFERENCES cases(id) ON DELETE CASCADE,
      old_settlement_status TEXT NOT NULL,
      new_settlement_status TEXT NOT NULL,
      old_case_status TEXT,
      new_case_status TEXT,
      actor_id INTEGER NOT NULL,
      reason TEXT NOT NULL,
      payment_transaction_id INTEGER,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS rollback_cases (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      organization_id INTEGER NOT NULL,
      client_id INTEGER NOT NULL,
      case_id INTEGER NOT NULL,
      original_owner_id INTEGER,
      rollback_owner_id INTEGER,
      rollback_status TEXT NOT NULL DEFAULT 'OPEN',
      remarks TEXT,
      assigned_at TEXT,
      closed_at TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS rollback_assignments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      rollback_case_id INTEGER NOT NULL,
      executive_id INTEGER NOT NULL,
      assigned_by INTEGER NOT NULL,
      assigned_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS rollback_history (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      rollback_case_id INTEGER NOT NULL,
      action TEXT NOT NULL,
      actor_id INTEGER NOT NULL,
      remarks TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS import_batches (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      organization_id INTEGER NOT NULL,
      client_id INTEGER NOT NULL,
      import_type TEXT NOT NULL,
      file_name TEXT NOT NULL,
      uploaded_by INTEGER NOT NULL,
      total_rows INTEGER NOT NULL DEFAULT 0,
      inserted_rows INTEGER NOT NULL DEFAULT 0,
      updated_rows INTEGER NOT NULL DEFAULT 0,
      error_rows INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'PREVIEW',
      mapping_json TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS import_rows (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      import_batch_id INTEGER NOT NULL REFERENCES import_batches(id) ON DELETE CASCADE,
      row_number INTEGER NOT NULL,
      agreement_id TEXT,
      action_taken TEXT NOT NULL,
      raw_json TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS import_errors (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      import_batch_id INTEGER NOT NULL REFERENCES import_batches(id) ON DELETE CASCADE,
      row_number INTEGER NOT NULL,
      agreement_id TEXT,
      error_code TEXT NOT NULL,
      error_message TEXT NOT NULL,
      raw_json TEXT
    );

    CREATE TABLE IF NOT EXISTS export_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      organization_id INTEGER NOT NULL,
      client_id INTEGER,
      user_id INTEGER NOT NULL,
      export_type TEXT NOT NULL,
      filters_json TEXT,
      row_count INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS system_settings (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      organization_id INTEGER NOT NULL,
      setting_key TEXT NOT NULL,
      setting_value_json TEXT NOT NULL,
      updated_by INTEGER,
      updated_at TEXT NOT NULL,
      UNIQUE (organization_id, setting_key)
    );

    CREATE TABLE IF NOT EXISTS client_settings (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      organization_id INTEGER NOT NULL,
      client_id INTEGER NOT NULL,
      setting_key TEXT NOT NULL,
      setting_value_json TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE (client_id, setting_key)
    );

    CREATE TABLE IF NOT EXISTS executive_capacity_settings (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      organization_id INTEGER NOT NULL,
      user_id INTEGER NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
      max_active_cases INTEGER NOT NULL DEFAULT 250,
      max_active_pos_paise INTEGER NOT NULL DEFAULT 2500000000,
      default_weight REAL NOT NULL DEFAULT 1.0,
      eligible_cities_json TEXT,
      eligible_buckets_json TEXT,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS saved_filters (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      organization_id INTEGER NOT NULL REFERENCES organizations(id),
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      client_id INTEGER,
      scope TEXT NOT NULL DEFAULT 'CASES',
      name TEXT NOT NULL,
      filters_json TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_saved_filters_user ON saved_filters(organization_id, user_id, scope);
  `);

  // Safe idempotent column & enum migrations for pre-existing SQLite databases
  const ensureColumn = (table: string, column: string, ddl: string) => {
    const cols = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
    if (!cols.some((c) => c.name === column)) {
      db.exec(`ALTER TABLE ${table} ADD COLUMN ${ddl};`);
    }
  };
  ensureColumn('payment_upload_batches', 'status', "status TEXT NOT NULL DEFAULT 'COMMITTED'");
  ensureColumn('payment_upload_batches', 'mapping_json', 'mapping_json TEXT');
  ensureColumn('audit_logs', 'prev_hash', 'prev_hash TEXT');
  ensureColumn('audit_logs', 'entry_hash', 'entry_hash TEXT');

  const casesTableSql = (
    db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'cases'").get() as
      | { sql: string }
      | undefined
  )?.sql;
  if (casesTableSql && (casesTableSql.includes("'Already Paid'") || casesTableSql.includes("'Unsettled'"))) {
    const hasDiscrepancyCol = (db.prepare('PRAGMA table_info(cases)').all() as Array<{ name: string }>).some(
      (c) => c.name === 'settlement_discrepancy_flag'
    );
    db.exec('PRAGMA foreign_keys = OFF;');
    try {
      withTransaction(() => {
        db.exec(`
          CREATE TABLE cases_migrated (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            organization_id INTEGER NOT NULL REFERENCES organizations(id),
            client_id INTEGER NOT NULL REFERENCES clients(id),
            agreement_id TEXT NOT NULL,
            customer_name TEXT NOT NULL,
            mobile_number TEXT,
            city TEXT,
            bucket TEXT,
            emi_amount_paise INTEGER NOT NULL DEFAULT 0,
            principal_outstanding_paise INTEGER NOT NULL DEFAULT 0,
            approximate_foreclosure_amount_paise INTEGER NOT NULL DEFAULT 0,
            current_owner_id INTEGER REFERENCES users(id),
            case_status TEXT NOT NULL DEFAULT 'Unassigned' CHECK (case_status IN (
              'Unassigned', 'Active', 'Release Requested', 'Ready to Assign',
              'Closed Settled', 'Rollback Assigned', 'Rollback Closed', 'Restricted / Under Review'
            )),
            settlement_status TEXT NOT NULL DEFAULT 'UNPAID' CHECK (settlement_status IN (
              'UNPAID', 'PARTIALLY_PAID', 'PENDING_SETTLEMENT_REVIEW', 'FULLY_SETTLED'
            )),
            is_locked INTEGER NOT NULL DEFAULT 0,
            settlement_discrepancy_flag INTEGER NOT NULL DEFAULT 0,
            case_age_days INTEGER NOT NULL DEFAULT 0,
            version INTEGER NOT NULL DEFAULT 1,
            last_feedback TEXT,
            last_contact_at TEXT,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL,
            UNIQUE (organization_id, client_id, agreement_id)
          );
          INSERT INTO cases_migrated (
            id, organization_id, client_id, agreement_id, customer_name, mobile_number, city, bucket,
            emi_amount_paise, principal_outstanding_paise, approximate_foreclosure_amount_paise,
            current_owner_id, case_status, settlement_status, is_locked, settlement_discrepancy_flag,
            case_age_days, version, last_feedback, last_contact_at, created_at, updated_at
          )
          SELECT
            id, organization_id, client_id, agreement_id, customer_name, mobile_number, city, bucket,
            emi_amount_paise, principal_outstanding_paise, approximate_foreclosure_amount_paise,
            current_owner_id,
            CASE case_status WHEN 'Already Paid' THEN 'Closed Settled' ELSE case_status END,
            CASE settlement_status
              WHEN 'Unsettled' THEN 'UNPAID'
              WHEN 'Partial Payment' THEN 'PARTIALLY_PAID'
              WHEN 'Pending Settlement Review' THEN 'PENDING_SETTLEMENT_REVIEW'
              WHEN 'Settled' THEN 'FULLY_SETTLED'
              ELSE settlement_status
            END,
            is_locked,
            ${hasDiscrepancyCol ? 'settlement_discrepancy_flag' : '0'},
            case_age_days, version, last_feedback, last_contact_at, created_at, updated_at
          FROM cases;
          DROP TABLE cases;
          ALTER TABLE cases_migrated RENAME TO cases;
          CREATE INDEX IF NOT EXISTS idx_cases_scope ON cases(organization_id, client_id, case_status, bucket, city);
          CREATE INDEX IF NOT EXISTS idx_cases_owner ON cases(current_owner_id, case_status);
        `);
      });
    } finally {
      db.exec('PRAGMA foreign_keys = ON;');
    }
  } else {
    ensureColumn('cases', 'settlement_discrepancy_flag', 'settlement_discrepancy_flag INTEGER NOT NULL DEFAULT 0');
  }

  const insertRole = db.prepare(
    'INSERT OR IGNORE INTO roles (code, name, description) VALUES (?, ?, ?)'
  );
  insertRole.run(
    'MANAGEMENT',
    'Management / Admin',
    'Full authorized portfolio control, allocation, approvals, financial decisions, and settings.'
  );
  insertRole.run(
    'EMPLOYEE',
    'Employee',
    'Manage own active cases, record feedback, request releases, and participate in transfers.'
  );
}
