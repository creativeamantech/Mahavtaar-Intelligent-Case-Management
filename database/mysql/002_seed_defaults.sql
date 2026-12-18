-- ============================================================================
-- MAHAVTAAR INTELLIGENT CASE MANAGER
-- MySQL 8 / MariaDB Reference Seed Script (002_seed_defaults.sql)
-- Inserts system roles, permissions, and default configurable release reasons.
-- Note: No hardcoded production credentials or fake clients are inserted.
-- ============================================================================

INSERT IGNORE INTO roles (code, name, description) VALUES
  ('MANAGEMENT', 'Management / Admin', 'Full authorized portfolio control, allocation, approvals, financial decisions, and settings.'),
  ('EMPLOYEE', 'Employee', 'Manage own active cases, record feedback, request releases, and participate in transfers.');

INSERT IGNORE INTO permissions (code, description) VALUES
  ('cases.view_all', 'View all cases within authorized organization and clients'),
  ('cases.view_own', 'View assigned active cases only'),
  ('cases.import_master', 'Upload and commit master allocation spreadsheets'),
  ('allocations.execute', 'Run Smart Distribution Engine and bulk assignments'),
  ('releases.request', 'Submit release requests for owned active cases'),
  ('releases.approve', 'Approve, reject, or return employee release requests'),
  ('payments.import', 'Upload payment sheets and resolve Paid/Unpaid decisions'),
  ('settlements.confirm', 'Confirm full case settlement (Closed Settled / FULLY_SETTLED)'),
  ('rollback.manage', 'Manage rollback assignments and reversals'),
  ('settings.manage', 'Manage clients, employees, capacities, and system settings');
