# Mahavtaar Intelligent Case Manager — API Documentation

All endpoints are rooted at `/api/v1`. Protected routes require an `Authorization: Bearer <token>` header (except CSV download endpoints which accept Bearer headers via authenticated `fetch`). All timestamps are stored and returned in **UTC ISO-8601** (`Z`) and rendered in **IST (`Asia/Kolkata`)** on the client. All monetary quantities are transmitted in **integer paise** (`100 paise = ₹1.00`) to prevent floating-point drift.

---

## 1. Health & Authentication (`/api/v1/auth`, `/api/v1/health`)

| Method | Path | Role | Description |
|---|---|---|---|
| `GET` | `/api/v1/health` | Public | Returns service health and UTC timezone confirmation. |
| `GET` | `/api/v1/auth/status` | Public | Returns `{ needsFirstAdminSetup, organizationName, isDemo }`. |
| `POST` | `/api/v1/auth/bootstrap-admin` | Public (1-time) | Creates first organization and initial `MANAGEMENT` user when `users` table is empty. Returns `{ token, expiresAt, user, clients }`. |
| `POST` | `/api/v1/auth/login` | Public (Rate-limited) | Authenticates user with `scrypt` verification. Returns `{ token, expiresAt, user, clients }`. |
| `POST` | `/api/v1/auth/logout` | Any Authenticated | Revokes the active session token and logs `USER_LOGOUT`. |
| `GET` | `/api/v1/auth/me` | Any Authenticated | Returns current user profile and authorized client list. |
| `POST` | `/api/v1/auth/load-demo` | `MANAGEMENT` | Seeds realistic multi-client demo portfolio (`is_demo = 1`) for evaluation. |
| `POST` | `/api/v1/auth/clear-demo` | `MANAGEMENT` | Purges all demo cases, transactions, transfers, releases, and rollbacks cleanly while keeping organization/admin accounts. |

---

## 2. Clients, Users, Settings & Audit (`/api/v1`)

| Method | Path | Role | Description |
|---|---|---|---|
| `GET` | `/api/v1/clients` | Any Authenticated | Lists clients authorized for the user with case & POS totals scoped to role. |
| `POST` | `/api/v1/clients` | `MANAGEMENT` | Creates a new client/lender (`name`, `code`, `contact_email`). |
| `PATCH` | `/api/v1/clients/:id` | `MANAGEMENT` | Updates client name, email, or `is_active` status. |
| `GET` | `/api/v1/users/executives` | Any Authenticated | Lists active executives authorized for `clientId`. Returns full workload metrics to `MANAGEMENT` and `{ id, name, city }` only to `EMPLOYEE`. |
| `GET` | `/api/v1/users` | `MANAGEMENT` | Lists all users with capacity limits, eligible cities/buckets, active workload, and authorized client IDs. |
| `POST` | `/api/v1/users` | `MANAGEMENT` | Creates user (`MANAGEMENT` or `EMPLOYEE`), capacity settings, and client permissions. Returns `{ id }`. |
| `PATCH` | `/api/v1/users/:id` | `MANAGEMENT` | Updates role, active flag, password, capacity settings, or client access permissions. |
| `GET` | `/api/v1/settings` | Any Authenticated | Retrieves organization settings map. |
| `PUT` | `/api/v1/settings` | `MANAGEMENT` | Upserts an organization setting key/value pair with before/after audit logging. |
| `GET` | `/api/v1/audit` | `MANAGEMENT` | Paginated immutable audit log viewer with search and action filter. |

---

## 3. Cases Register (`/api/v1/cases`)

| Method | Path | Role | Description |
|---|---|---|---|
| `GET` | `/api/v1/cases/summary` | Any Authenticated | Returns quick case/POS counts, bucket/city breakdown, and recent allocation batches. |
| `GET` | `/api/v1/cases` | Any Authenticated | Paginated cases register supporting `clientId`, `assignedState`, `bucket`, `city`, `caseStatus`, `paidState` (`PAID`, `UNPAID`, `PENDING_REVIEW`, `PENDING_SETTLEMENT`, `ROLLBACK`), `ownerId`, `minPos`, `maxPos`, `search`, `sortBy`, `sortDir`. Returns `403` if explicit `clientId` is unauthorized. |
| `GET` | `/api/v1/cases/export.csv` | Any Authenticated | Exports filtered register to CSV and logs to `export_logs` and `audit_logs`. |
| `GET` | `/api/v1/cases/:id` | Any Authenticated | Detailed case dossier (`caseRecord`, `ownershipHistory`, `attributesHistory`, `statusHistory`, `feedback`, `paymentHistory`). Employees may only inspect actively owned cases (`403` otherwise). |
| `POST` | `/api/v1/cases/:id/feedback` | Any Authenticated | Logs follow-up feedback (`feedback_type`, `contact_status`, `remarks`, `next_follow_up_at`). |

---

## 4. Master Allocation Imports (`/api/v1/imports`)

| Method | Path | Role | Description |
|---|---|---|---|
| `GET` | `/api/v1/imports/master/template.csv` | `MANAGEMENT` | Downloads sample CSV template for master case ingestion. |
| `GET` | `/api/v1/imports/batches` | `MANAGEMENT` | Lists recent master import batches. |
| `POST` | `/api/v1/imports/master/parse` | `MANAGEMENT` | Parses uploaded `.csv`/`.xls`/`.xlsx` (`multipart/form-data` with `clientId` and `file`) and returns `{ batchId, headers, suggestedMapping, sampleRows }`. |
| `POST` | `/api/v1/imports/master/:batchId/validate` | `MANAGEMENT` | Validates mapped rows, detects inserts vs updates, and logs row-level errors. |
| `POST` | `/api/v1/imports/master/:batchId/commit` | `MANAGEMENT` | Commits validated inserts/updates atomically, preserving existing ownership, lock state, and tracking attribute diffs in `case_attributes_history`. |
| `GET` | `/api/v1/imports/:batchId/errors.csv` | `MANAGEMENT` | Downloads row-level validation errors as CSV. |

---

## 5. Smart Allocation Engine & Bulk Assignment (`/api/v1/allocations`)

| Method | Path | Role | Description |
|---|---|---|---|
| `POST` | `/api/v1/allocations/select-summary` | `MANAGEMENT` | Previews count and POS matching allocation selection filters (`caseIds`, `agreementIds`, or numeric/categorical filters). |
| `POST` | `/api/v1/allocations/preview` | `MANAGEMENT` | Runs selected algorithm (`EQUAL`, `ROUND_ROBIN`, `ABC_RATIO`, `WEIGHTED`, `CUSTOM`, `LOWER_MIDDLE_UPPER`, `POS_BALANCED`, `RANDOM_SHUFFLE`, `BUCKET_WISE`, `CITY_WISE`, `CAPACITY_BASED`, `HYBRID`) and saves a 30-minute snapshot with optimistic case `version` map and `previewToken`. |
| `POST` | `/api/v1/allocations/commit` | `MANAGEMENT` | Atomically commits `previewToken`, verifies live case `version` and eligibility, closes prior ownership intervals, opens new intervals, and records `allocation_batches` + `allocation_audit`. Returns `409 Conflict` if any case changed concurrently. |
| `GET` | `/api/v1/allocations/bulk-template.csv` | `MANAGEMENT` | Downloads bulk Agreement ID + Executive assignment CSV template. |
| `POST` | `/api/v1/allocations/bulk-validate` | `MANAGEMENT` | Validates pasted pairs (`pasteText`) or uploaded spreadsheet (`mode=EXCEL`) for client existence, executive authorization, locks, and existing ownership. Issues `previewToken` if valid. |
| `GET` | `/api/v1/allocations/strategies` | `MANAGEMENT` | Lists saved allocation strategy templates. |
| `POST` | `/api/v1/allocations/strategies` | `MANAGEMENT` | Saves reusable strategy template. |
| `DELETE` | `/api/v1/allocations/strategies/:id` | `MANAGEMENT` | Deletes strategy template. |
| `GET` | `/api/v1/allocations/batches` | `MANAGEMENT` | Lists recent committed allocation batches. |

---

## 6. Release Requests & Ready-to-Assign Pool (`/api/v1/releases`)

| Method | Path | Role | Description |
|---|---|---|---|
| `GET` | `/api/v1/releases/reasons` | Any Authenticated | Lists configurable release reason labels. |
| `PUT` | `/api/v1/releases/reasons` | `MANAGEMENT` | Updates configurable organization release reasons. |
| `GET` | `/api/v1/releases` | Any Authenticated | Lists release requests (`PENDING`, `APPROVED`, `REJECTED`, `CLARIFICATION_REQUESTED`) scoped to role. |
| `POST` | `/api/v1/releases` | Any Authenticated | Submits single or batch release requests (`caseIds`, `releaseReason`, `remarks`, `lastFeedback`). Moves case status to `Release Requested` without altering active ownership. |
| `POST` | `/api/v1/releases/:id/review` | `MANAGEMENT` | Reviews pending request (`APPROVE`, `REJECT`, `CLARIFICATION_REQUESTED`). Approval atomically closes ownership interval, records `case_release_history`, clears `current_owner_id`, and places eligible cases into `Ready to Assign`. |
| `GET` | `/api/v1/releases/ready-pool` | `MANAGEMENT` | Lists unassigned `Ready to Assign` cases strictly excluding settled, locked, and pending-release cases, enriched with prior owner, release reason, and `days_in_ready_to_assign`. |

---

## 7. Atomic Case Transfers (`/api/v1/transfers`)

| Method | Path | Role | Description |
|---|---|---|---|
| `GET` | `/api/v1/transfers` | Any Authenticated | Lists transfer batches with nested case items scoped to role. |
| `POST` | `/api/v1/transfers` | Any Authenticated | Submits atomic batch transfer (`caseIds`, `receivingEmployeeId`, `reason`) in `PENDING_ACCEPTANCE` state. |
| `POST` | `/api/v1/transfers/:id/respond` | Recipient / `MANAGEMENT` | Recipient records `ACCEPT` or `REJECT`. Ownership remains unchanged until Management approval. |
| `POST` | `/api/v1/transfers/:id/approve` | `MANAGEMENT` | Approves (`APPROVE`) an `ACCEPTED` batch or rejects (`REJECT`). Atomically closes requester's `[assigned_at, released_at)` interval and opens recipient's interval. |
| `POST` | `/api/v1/transfers/direct-reassign` | `MANAGEMENT` | Directly reassigns unlocked cases without recipient acceptance while preserving full ownership history. |

---

## 8. Payments, Attribution & Settlement (`/api/v1/payments`)

| Method | Path | Role | Description |
|---|---|---|---|
| `GET` | `/api/v1/payments/template.csv` | Any Authenticated | Downloads sample `DAC` / `ECS` / `SPECIAL` payment sheet template. |
| `GET` | `/api/v1/payments` | Any Authenticated | Lists transactions scoped to role plus separate `dacPaidPaise`, `ecsPaidPaise`, and `specialPaidPaise` totals and `exceptionCount`. |
| `POST` | `/api/v1/payments/upload` | `MANAGEMENT` | Ingests CSV/XLS/XLSX payments (`clientId`, `file`). Rejects invalid/negative amounts, missing date/time, unknown agreements, and duplicate `(client_id, source_reference)`. Automatically resolves historical owner via `[assigned_at, released_at)` at `actual_payment_at` (IST parsed to UTC) or flags `UNATTRIBUTED_EXCEPTION` / `AMBIGUOUS_OWNERSHIP_EXCEPTION`. |
| `GET` | `/api/v1/payments/batches/:batchId/errors.csv` | `MANAGEMENT` | Downloads failed payment rows as CSV. |
| `POST` | `/api/v1/payments/:id/decision` | `MANAGEMENT` | Records `PAID` or `UNPAID` decision (strictly `403` for `EMPLOYEE`). Partial payments set `Partial Payment` or `Pending Settlement Review` without auto-marking `Already Paid`. |
| `POST` | `/api/v1/payments/:id/reverse` | `MANAGEMENT` | Logs separate `payment_reversals` event (`reason` mandatory) and marks transaction `REVERSED`. |
| `POST` | `/api/v1/payments/:id/resolve-attribution` | `MANAGEMENT` | Manually resolves an attribution exception to an authorized `EMPLOYEE`. |
| `POST` | `/api/v1/payments/settlements/confirm` | `MANAGEMENT` | Explicitly marks case `Already Paid` / `Settled`, sets `is_locked = 1`, closes open ownership interval, and logs `case_settlements`. |

---

## 9. Rollback Exception Workflow (`/api/v1/rollback`)

| Method | Path | Role | Description |
|---|---|---|---|
| `GET` | `/api/v1/rollback` | Any Authenticated | Lists rollback cases (Employee sees assigned rollback queue only) with original DAC owner and original paid amounts preserved. |
| `GET` | `/api/v1/rollback/eligible-cases` | `MANAGEMENT` | Lists settled (`Already Paid`) cases eligible for Rollback assignment. |
| `POST` | `/api/v1/rollback/assign` | `MANAGEMENT` | Assigns settled case to Rollback workflow (`Rollback Assigned`) without modifying original payment attribution or DAC totals. |
| `POST` | `/api/v1/rollback/:id/close` | `MANAGEMENT` | Closes rollback workflow (`Rollback Closed`). |

---

## 10. Dashboards, Reports & Intelligence (`/api/v1/dashboard`, `/api/v1/reports`)

| Method | Path | Role | Description |
|---|---|---|---|
| `GET` | `/api/v1/dashboard/management` | `MANAGEMENT` | Returns all 17 KPIs (`totalCases`/`Pos`, `assigned`, `unassigned`, `paid`, `unpaid`, `pendingSettlementReview`, `readyToAssign`, `releaseRequestsCount`, `rollback`, `totalDacPaise`, `totalEcsPaise`, `totalSpecialPaise`, `pendingPaymentDecisionsCount`, `unattributedPaymentsCount`, `activeClients`, `activeExecutives`), 4-tier cascading facets, hierarchical breakdown rows, and recent allocation batches. |
| `GET` | `/api/v1/dashboard/employee` | Any Authenticated | Returns 8 personal Employee KPIs, bucket breakdown, and recent attributed payments. |
| `GET` | `/api/v1/reports/catalog` | `MANAGEMENT` | Returns metadata for all 22 Collection Management reports. |
| `GET` | `/api/v1/reports/:reportKey` | `MANAGEMENT` | Executes any of the 22 reports (`clientId`, `startDate`, `endDate`) with unique-case POS queries and `agreementIds` drill-down arrays. |
| `GET` | `/api/v1/reports/:reportKey/export.csv` | `MANAGEMENT` | Streams UTF-8 CSV download for any of the 22 reports and writes `export_logs` + `audit_logs`. |
| `GET` | `/api/v1/reports/intelligence` | `MANAGEMENT` | Computes SQL-derived insights tagged strictly as `Verified Fact`, `Calculated Indicator`, `Suggested Action`, or `Incomplete Data`, backed by exact `agreementIds`. |
