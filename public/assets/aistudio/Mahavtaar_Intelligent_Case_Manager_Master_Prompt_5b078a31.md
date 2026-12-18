# MAHAVTAAR INTELLIGENT CASE MANAGER

## Complete Production-Ready Web Application --- Master Development Prompt

Act as a senior software architect, PHP/MySQL engineer, financial
systems specialist, data analyst, UI/UX designer, and QA engineer.

Build a complete, production-ready, intelligent web-based Case
Management and Collection Allocation System for **Mahavtaar
Enterprises**.

This must be a functional business application connected to a real
database, not a static dashboard, visual prototype, or frontend-only
demonstration.

The application must prioritize:

-   Financial accuracy and data integrity.
-   Simple, clean and intuitive user experience.
-   Fast bulk operations.
-   Intelligent case allocation and distribution.
-   Immutable ownership and payment history.
-   Multi-client support.
-   Accurate real-time reporting.
-   Complete auditability.
-   Reliability under concurrent users.

Do not sacrifice accuracy for visual appearance or convenience.

------------------------------------------------------------------------

# 1. PRODUCT OBJECTIVE

Create a centralized platform to manage EMI collection cases, executive
allocation, case ownership, payment transactions, release requests,
shuffled allocations, rollback assignments, and management intelligence.

Management should be able to understand the complete business position
from one dashboard.

Employees should be able to manage their own assigned cases, request
case releases, request transfers, and view their individual collection
performance.

The platform should eliminate dependence on manually maintained Excel
allocation files while continuing to support Excel and Google Sheets as
import/export sources.

## Core modules

1.  Management Dashboard.
2.  Employee Dashboard.
3.  Multi-Client Management.
4.  Employee Management.
5.  Master Allocation Import.
6.  Case Management.
7.  Case Assignment.
8.  Smart Distribution Engine.
9.  Bulk Excel Assignment.
10. Bulk Paste Assignment.
11. Case Release Management.
12. Ready-to-Assign Pool.
13. Shuffle Allocation.
14. Transfer Requests.
15. Payment Upload and Reconciliation.
16. Payment Attribution.
17. Paid and Unpaid Management.
18. Rollback Management.
19. Collection Reports.
20. Case Intelligence and Analytics.
21. Excel/CSV Import and Export.
22. Audit History.
23. System Settings.

------------------------------------------------------------------------

# 2. TECHNOLOGY STACK

Build the application using the following stack.

## Backend

-   PHP 8.2 or later.
-   MySQL 8 / MariaDB compatible database.
-   PDO prepared statements.
-   REST API architecture.
-   Server-side business logic.
-   Database transactions.
-   Role-based access control.
-   Secure session management.
-   CSRF protection.
-   Input validation and output escaping.

## Frontend

Preferred: - React. - TypeScript. - Vite. - Tailwind CSS. - Reusable
component architecture. - TanStack Query or an equivalent server-state
library. - React Router. - Responsive charts and data tables.

If the hosting environment requires a simpler deployment, use a build
process that generates static frontend assets served by PHP.

Do not use a WebView-based mobile architecture. This is a browser-based
web application, designed to work on desktop, tablet and mobile
browsers.

## Database

-   MySQL/MariaDB is the primary system of record.
-   Monetary amounts must use DECIMAL, never floating-point types.
-   Store timestamps in UTC.
-   Display dates and times in Asia/Kolkata.
-   Use database indexes, foreign keys and unique constraints.
-   Use transactions for all critical allocation and financial
    operations.

## Hosting

Target Hostinger Business shared hosting.

The application must work without requiring Docker, a permanently
running Node.js process, Redis, or a dedicated server.

Use Node.js only during frontend development/build if required. Deploy
compiled frontend assets and PHP APIs to hosting.

Provide installation documentation, database migration scripts,
environment configuration, and deployment instructions.

------------------------------------------------------------------------

# 3. MULTI-CLIENT ARCHITECTURE

The application must support multiple organizations and financial
clients.

Each organization can manage multiple clients.

Examples of financial clients may include: - IDFC FIRST Bank. - Kotak
Mahindra Bank. - Bajaj Finance. - Axis Finance. - Other clients added by
management.

These are examples, not hardcoded client records.

All case, payment, allocation and reporting records must be associated
with the appropriate organization and client.

A user must never access another organization's data without explicit
authorization.

Agreement ID uniqueness:

`UNIQUE(organization_id, client_id, agreement_id)`

All database queries must apply the user's authorized organization and
client scope.

------------------------------------------------------------------------

# 4. USER ROLES AND PERMISSIONS

Implement exactly TWO application roles.

## Role 1: Management / Admin

Management can:

-   View all authorized client data.
-   Add and manage employees.
-   Upload master allocation files.
-   Upload payment files.
-   Import and export data.
-   Assign and reassign cases.
-   Use bulk assignment.
-   Use the Smart Distribution Engine.
-   Approve or reject release requests.
-   Manage Ready-to-Assign cases.
-   Shuffle cases.
-   Approve employee transfer requests.
-   Manage rollback cases.
-   Confirm case settlement.
-   Correct eligible data through controlled workflows.
-   View payment attribution.
-   View all dashboards and reports.
-   View audit logs.
-   Manage system settings.

## Role 2: Employee

Employees can:

-   View their own assigned active cases.
-   Search their own cases.
-   View customer and case details permitted by management.
-   Record permitted feedback and remarks.
-   Request case transfers.
-   Accept or reject incoming transfer requests.
-   Request release of their own cases.
-   View their release request status.
-   View their own payment attribution.
-   View DAC collection.
-   View ECS and Special separately.
-   View their own rollback assignments.
-   View their case ownership history.

Employees must not be able to:

-   Directly change ownership without authorization.
-   Approve their own release requests.
-   Change payment Paid/Unpaid decisions.
-   Change historical payment attribution.
-   Edit financial records.
-   Access other employees' private case records unless explicitly
    permitted by management.

Do not introduce a Team Leader role or hierarchy.

------------------------------------------------------------------------

# 5. DATABASE ARCHITECTURE

Design a normalized relational schema with appropriate indexes and
foreign keys.

At minimum, create the following logical tables.

## Identity and organization

-   organizations
-   clients
-   users
-   user_sessions
-   user_client_permissions
-   roles
-   permissions
-   audit_logs

## Case management

-   cases
-   case_attributes_history
-   case_feedback
-   case_status_history
-   case_documents
-   case_notes

## Ownership

-   case_ownership_history
-   case_transfer_requests
-   case_release_requests
-   case_release_history

## Allocation

-   allocation_batches
-   allocation_batch_items
-   allocation_strategies
-   allocation_strategy_rules
-   allocation_executives
-   allocation_preview_results
-   allocation_audit

## Payments

-   payment_upload_batches
-   payment_transactions
-   payment_attributions
-   payment_reversals
-   payment_decisions
-   payment_import_errors

## Settlement and rollback

-   case_settlements
-   rollback_cases
-   rollback_assignments
-   rollback_history

## Import/export

-   import_batches
-   import_rows
-   import_errors
-   export_logs

## Settings

-   system_settings
-   client_settings
-   executive_capacity_settings

Provide complete SQL migration scripts, seed scripts and an ER diagram.

Do not put everything into one oversized table.

Use organization_id and client_id wherever relevant.

------------------------------------------------------------------------

# 6. MASTER CASE RECORD

Every Agreement ID must have one canonical case record.

Required fields:

-   id
-   organization_id
-   client_id
-   agreement_id
-   customer_name
-   mobile_number
-   city
-   bucket
-   emi_amount
-   principal_outstanding
-   approximate_foreclosure_amount
-   current_owner_id
-   case_status
-   settlement_status
-   is_locked
-   created_at
-   updated_at

Additional fields can be added when justified.

The Agreement ID must be the primary business identifier.

Do not create duplicate case records when the same Agreement ID appears
in multiple imports.

Master Allocation imports should update the canonical case record
according to defined field-level update rules.

Changes to city, bucket, POS or other reporting attributes must be
historically traceable.

If historical city-wise or bucket-wise reporting is required, use
effective-dated attribute history or reporting snapshots. Do not
silently rewrite historical reporting classifications.

POS must be calculated from unique case records, not payment
transactions.

Never sum the POS repeatedly because a case has multiple payment
records.

------------------------------------------------------------------------

# 7. CASE OWNERSHIP ENGINE

Ownership must be historically accurate.

Create an immutable ownership history.

Each ownership record must include:

-   case_id
-   owner_id
-   assigned_at
-   released_at
-   assignment_type
-   assigned_by
-   assignment_batch_id
-   transfer_reference
-   release_reference

Ownership periods use half-open intervals:

`[assigned_at, released_at)`

At the exact transfer timestamp, the new executive becomes the owner.

Rules:

1.  A case may have only one active owner.
2.  Historical ownership periods must never be deleted.
3.  Reassignment must close the old ownership period and create a new
    one.
4.  All ownership changes must occur in a database transaction.
5.  Use row locking with `SELECT ... FOR UPDATE` where appropriate.
6.  Prevent overlapping ownership intervals.
7.  Handle concurrent assignment attempts safely.
8.  Record the exact ownership timestamp.
9.  Do not guess ownership if a payment timestamp does not match an
    ownership period.
10. Flag missing or ambiguous attribution for management review.

Keep ownership and payment attribution as separate concepts.

------------------------------------------------------------------------

# 8. CASE STATUS AND SETTLEMENT

Implement separate case-level settlement status and payment transaction
decisions.

Suggested case states:

-   Unassigned.
-   Active.
-   Release Requested.
-   Ready to Assign.
-   Already Paid.
-   Rollback Assigned.
-   Rollback Closed.
-   Restricted / Under Review.

Payment transaction states:

-   Pending Review.
-   Paid.
-   Unpaid.
-   Reversed, where supported by a separate reversal event.

A partial payment must not automatically make a case Already Paid.

Only management can confirm that the case is fully settled.

When management confirms full settlement:

-   Mark case as Already Paid.
-   Store settlement confirmation timestamp and user.
-   Remove it from normal employee active workload.
-   Lock ordinary assignment.
-   Preserve all ownership and payment history.
-   Allow a separate management-only rollback workflow when required.

------------------------------------------------------------------------

# 9. PAYMENT MANAGEMENT AND ATTRIBUTION

This module is financially critical.

One Agreement ID may have multiple payment transactions.

Each transaction must have its own:

-   Transaction ID.
-   Agreement ID.
-   Amount.
-   Payment type.
-   Actual payment date.
-   Actual payment time.
-   Payment timestamp.
-   Management Paid/Unpaid decision.
-   Upload batch.
-   Source reference.
-   Decision maker.
-   Decision timestamp.
-   Owner at payment timestamp.
-   Ownership history reference.
-   Attribution status.

Payment types:

1.  DAC.
2.  ECS.
3.  SPECIAL.

## Collection calculation

Employee total collection must equal:

`SUM(amount WHERE decision = 'PAID' AND payment_type = 'DAC' AND attributed_owner_id = employee_id)`

ECS and SPECIAL must never be included in DAC collection totals.

They must remain separately visible in reports.

Unpaid transactions do not count as realized collection.

Do not combine DAC, ECS and SPECIAL into one employee collection figure.

## Payment attribution

For every transaction:

1.  Read the actual payment timestamp.
2.  Identify the ownership period containing that timestamp.
3.  Attribute the transaction to that historical owner.
4.  Preserve the original attribution.
5.  Flag cases where ownership cannot be determined.

The upload timestamp must never replace the actual payment timestamp.

Paid payment attribution must not change when a case is reassigned
later.

## Financial integrity

-   Use DECIMAL for money.
-   Store original payment transactions permanently.
-   Do not delete financial history.
-   Reversals must be separate financial events.
-   Prevent duplicate imports using reliable source references and
    idempotency rules.
-   Do not treat rollback reassignment as a financial reversal.
-   Do not infer Paid from amount or cumulative totals.

Management explicitly decides Paid or Unpaid for each transaction.

------------------------------------------------------------------------

# 10. CASE RELEASE MANAGEMENT

Create a dedicated Case Release workflow.

## Employee release request

Employees can select one or more cases from My Cases.

Mandatory information:

-   Release reason.
-   Remarks.
-   Last action or feedback.
-   Submission timestamp.

Suggested release reasons:

-   Customer not contactable.
-   Wrong contact details.
-   Customer shifted.
-   Customer dispute.
-   Dealer issue.
-   Fraud concern.
-   Customer unavailable.
-   Repeated unsuccessful attempts.
-   Other.

Allow management to configure additional reasons.

## Release approval

Management can:

-   Approve.
-   Reject.
-   Return for clarification.

Management must see:

-   Agreement ID.
-   Current executive.
-   Ownership duration.
-   Customer details.
-   Previous feedback.
-   Payment history.
-   Last contact date.
-   Release reason.
-   Remarks.

A release request does not change ownership until approved.

On approval:

-   Close the existing ownership period.
-   Record the release timestamp.
-   Remove the case from the executive's active workload.
-   Move eligible cases into Ready to Assign.
-   Preserve all historical records.

On rejection, the case remains with the original owner.

------------------------------------------------------------------------

# 11. READY-TO-ASSIGN POOL

Create a separate Ready to Assign module.

Display:

-   Agreement ID.
-   Client.
-   City.
-   Bucket.
-   POS.
-   EMI.
-   Previous executive.
-   Previous assignment date.
-   Release reason.
-   Release approval date.
-   Days in Ready to Assign.

Filters:

-   Client.
-   City.
-   Bucket.
-   POS range.
-   Release reason.
-   Previous executive.
-   Date range.

Management can select multiple eligible cases and distribute them using
the Smart Distribution Engine.

Only eligible cases can enter this pool.

Exclude:

-   Fully settled cases.
-   Rollback-locked cases.
-   Cases under restricted review.
-   Cases with unresolved ownership conflicts.
-   Cases with pending release approval.

------------------------------------------------------------------------

# 12. SMART DISTRIBUTION ENGINE

This is one of the most important features.

Management must be able to select cases and distribute them among
executives using multiple algorithms.

Do not implement allocation as a simple dropdown with fake results.

Create a real allocation engine with configurable rules, preview
calculations and transactional execution.

## A. Case selection methods

Management can select cases using:

1.  Individual Agreement ID selection.
2.  Select all filtered cases.
3.  Select by client.
4.  Select by city.
5.  Select by bucket.
6.  Select Assigned cases.
7.  Select Unassigned cases.
8.  Select Ready to Assign cases.
9.  Select by POS range.
10. Select by EMI range.
11. Select by foreclosure amount.
12. Select by case age.
13. Select by previous executive.
14. Select by release date.
15. Select by release reason.
16. Upload Excel/CSV.
17. Bulk paste Agreement IDs.
18. Combine multiple filters.
19. Exclude selected cases manually.

Show the total number of selected unique Agreement IDs and total POS
before proceeding.

## B. Executive selection

Management can select:

-   One executive.
-   Multiple executives.
-   All active eligible executives.
-   Executives filtered by client.
-   Executives filtered by city or eligibility.
-   Executives with available capacity.

Allow manual inclusion and exclusion of executives.

## C. Allocation methods

Implement all of the following.

### 1. Equal Distribution

Distribute the selected cases equally among selected executives.

Example:

100 cases across 5 executives = 20 cases each.

When the total is not divisible, distribute the remainder using a
defined deterministic ordering or rotation rule.

### 2. Round Robin

Distribute one case at a time in rotation.

Example:

A → B → C → D → A → B.

Allow a configurable starting executive.

### 3. ABC Ratio Distribution

Allow management to define a ratio or percentage per executive.

Example:

-   Executive A: 50%.
-   Executive B: 30%.
-   Executive C: 20%.

Validate that the total ratio equals 100%.

Provide clear rounding and remainder allocation rules.

### 4. Lower / Middle / Upper Distribution

Allow cases to be divided into three groups based on a selected metric:

-   POS.
-   EMI amount.
-   Foreclosure amount.
-   Case age.
-   Another supported numeric metric.

Provide two options:

-   Quantile-based split: approximately equal numbers of cases in each
    group.
-   Value-range split: management defines thresholds.

Allow management to assign different groups to different executives or
distribute each group independently.

Make it clear that Lower, Middle and Upper describe the selected metric,
not case quality.

### 5. POS-Balanced Distribution

Balance total principal outstanding across executives.

The objective is to reduce the difference between each executive's
assigned POS while respecting eligibility constraints.

Do not optimize only for case count.

### 6. Weighted Distribution

Allow each executive to have a configurable weight or capacity.

Example:

Executive A weight 1.0, B weight 1.5, C weight 0.5.

Use weights to determine allocation shares.

### 7. Random Shuffle

Randomly distribute cases among selected executives.

Requirements:

-   Use a secure random generator.
-   Save the random seed or equivalent reproducibility information.
-   Record the algorithm and settings.
-   Allow reproducible previews.
-   Support optional balancing constraints.

### 8. Bucket-Wise Distribution

Divide cases by bucket first.

Then distribute each bucket among eligible executives.

Example:

-   B1 cases distributed equally.
-   B3 cases distributed equally.
-   B5 cases distributed equally.

Buckets must be loaded dynamically from actual data.

### 9. City-Wise Distribution

Distribute cases according to city eligibility and selected executive
preferences.

Allow management to define:

-   Executives eligible for each city.
-   City-specific allocation rules.
-   Equal or weighted allocation within each city.

### 10. Executive Capacity-Based Distribution

Allow each executive to have a maximum active case count or POS
capacity.

Never allocate beyond configured capacity unless management explicitly
overrides it.

### 11. Custom Distribution

Management can enter an exact case count or percentage for each
executive.

The system must validate that the requested distribution matches the
selected case count.

### 12. Hybrid Distribution

Allow combining methods.

Example:

1.  Divide cases by bucket.
2.  Balance POS within each bucket.
3.  Respect executive city eligibility.
4.  Allocate according to executive capacity.
5.  Use Round Robin for remaining cases.

Allow management to save this combination as a reusable strategy.

## D. Allocation configuration

Provide dynamic controls based on the selected method.

Examples:

-   Starting executive for Round Robin.
-   Percentage per executive for ABC.
-   Thresholds for Lower/Middle/Upper.
-   POS balancing target.
-   Executive weight.
-   Executive maximum case count.
-   City eligibility.
-   Bucket eligibility.
-   Random shuffle settings.
-   Remainder distribution rule.

Do not show irrelevant settings for methods that do not use them.

## E. Allocation preview

Before committing, show:

-   Total selected cases.
-   Total selected POS.
-   Number of selected executives.
-   Cases per executive.
-   POS per executive.
-   Bucket-wise distribution.
-   City-wise distribution.
-   Lower/Middle/Upper distribution.
-   Current active workload.
-   Projected active workload.
-   Capacity violations.
-   Distribution imbalance.
-   Invalid or excluded cases.

Provide comparison between:

-   Current workload.
-   Proposed workload.
-   Workload difference.
-   Current POS.
-   Proposed POS.

Highlight any imbalance or constraint violation.

Allow management to change the configuration and regenerate the preview.

## F. Execution

Only management can confirm assignment.

The complete assignment batch must be atomic:

-   Either every validated assignment succeeds.
-   Or the entire batch fails without partial assignment.

Use database transactions and row-level locking.

Revalidate ownership and eligibility immediately before commit.

If any selected case has changed since preview, invalidate the preview
and require recalculation.

Preserve all previous ownership history.

## G. Saved allocation strategies

Allow management to save reusable templates, such as:

-   Equal Distribution.
-   POS Balanced.
-   Bucket Wise.
-   City Wise.
-   Monthly Shuffle.
-   High POS Balanced.
-   Custom Indore Allocation.

Save:

-   Method.
-   Rules.
-   Filters.
-   Executive weights.
-   Capacity constraints.
-   Configuration.
-   Creator.
-   Creation timestamp.

Templates must not retain stale case selections or silently allocate
cases when reopened.

------------------------------------------------------------------------

# 13. BULK ASSIGNMENT

Provide three assignment methods.

## Method 1: Excel / CSV Upload

Accept:

-   XLSX.
-   XLS.
-   CSV.

Example:

  Agreement ID   Executive Name
  -------------- ----------------
  187329802      Rahul
  178868190      Amit
  184963696      Priya

Support downloadable templates.

Validate all rows before assignment.

## Method 2: Bulk Paste

Provide a large paste area.

Support:

-   Tab-separated data.
-   Comma-separated data.
-   Newline-separated data.
-   Agreement ID + Executive Name.
-   Agreement ID only, with one selected executive.

Example:

``` text
187329802    Rahul
178868190    Amit
184963696    Priya
```

Detect column order where safely possible, but ask for mapping when
ambiguous.

## Method 3: Manual Bulk Assignment

Management can:

-   Filter cases.
-   Select multiple rows.
-   Select one or more executives.
-   Choose an allocation method.
-   Preview the distribution.
-   Confirm assignment.

## Validation rules

Flag:

-   Agreement ID not found.
-   Duplicate Agreement ID.
-   Executive not found.
-   Inactive executive.
-   Executive not authorized for the client.
-   Case already assigned.
-   Case already settled.
-   Rollback-locked case.
-   Pending release request.
-   Ownership conflict.
-   Invalid data.

Do not silently ignore errors.

Allow management to download the error report.

For strict batch operations, do not partially commit.

Provide an explicit option to remove invalid rows, generate a new
preview and submit the remaining valid batch.

## Bulk assignment audit

Record:

-   Batch ID.
-   Original file name.
-   Import method.
-   Operator.
-   Timestamp.
-   Selected cases.
-   Previous owners.
-   New owners.
-   Allocation method.
-   Allocation configuration.
-   Success/failure.
-   Error details.

------------------------------------------------------------------------

# 14. TRANSFER REQUESTS

Employees can request transfer of one or multiple cases to another
employee.

Recipient acceptance is required.

Management can directly reassign without recipient acceptance.

Batch transfer requests must be atomic.

A transfer request must not alter ownership until approved and accepted
according to the workflow.

Record:

-   Requesting employee.
-   Receiving employee.
-   Cases.
-   Reason.
-   Request timestamp.
-   Decision.
-   Acceptance timestamp.
-   Final ownership timestamp.

------------------------------------------------------------------------

# 15. ROLLBACK MANAGEMENT

Create a separate rollback workflow.

Fully settled cases may be assigned for rollback by management through a
dedicated exception.

Track separately:

-   Original executive.
-   Original ownership history.
-   Original payment attribution.
-   Original payment amount.
-   Original payment type.
-   Rollback executive.
-   Rollback assignment date.
-   Rollback status.
-   Rollback remarks.
-   Rollback closure date.

Rollback assignment must not change original DAC collection credit.

Rollback cases must not appear in ordinary active workload.

Financial reversal, where necessary, must be recorded as a separate
transaction.

------------------------------------------------------------------------

# 16. MANAGEMENT DASHBOARD

Create an intelligent dashboard powered entirely by real database data.

Do not hardcode example figures in production.

If no real data is connected, clearly label the environment as Demo.

## Dashboard KPI cards

-   Total Cases.
-   Total POS.
-   Assigned Cases.
-   Assigned POS.
-   Unassigned Cases.
-   Unassigned POS.
-   Paid Cases.
-   Paid POS.
-   Unpaid Cases.
-   Unpaid POS.
-   Pending Settlement Review.
-   Ready to Assign.
-   Release Requests.
-   Rollback Cases.
-   Total DAC Collection.
-   Total ECS.
-   Total Special.

Each card must be clickable.

Clicking a card opens the exact underlying case or transaction register.

## Filter hierarchy

The order must be exactly:

1.  Assigned / Unassigned.
2.  Bucket.
3.  City.
4.  Executive.

Executive selection is available only when Assigned is selected.

For Unassigned, do not show an executive selector.

Filters must cascade dynamically from database records.

Do not hardcode bucket names, city names or employee names.

Paid/Unpaid filters must be available at appropriate levels.

Preserve filters while navigating into details and returning to
summaries.

## Dashboard hierarchy

Portfolio Overview\
→ Assigned / Unassigned\
→ Bucket\
→ City\
→ Executive\
→ Paid / Unpaid\
→ Agreement ID Register

Every level must show:

-   Case count.
-   Total POS.
-   Paid case count.
-   Paid POS.
-   Unpaid case count.
-   Unpaid POS.
-   Pending/unknown categories where relevant.

Use unique case records for POS aggregation.

------------------------------------------------------------------------

# 17. INTELLIGENCE AND ANALYTICS

Build an intelligence layer that analyzes actual uploaded records.

Examples:

-   Which city has the highest unpaid POS?
-   Which bucket has the largest case concentration?
-   Which executives have the highest active POS?
-   Which executives have unusually low allocation?
-   Which cases have remained unassigned longest?
-   Which released cases are waiting too long?
-   Which buckets have the largest allocation gaps?
-   Which executives have the highest DAC collection?
-   Which city has the highest DAC collection?
-   Which executives have a high number of low-contact cases?
-   Which cases have repeated release requests?
-   Where is workload imbalance occurring?

All insights must be derived from actual database data.

Show the supporting Agreement IDs when an insight is opened.

Do not invent conclusions when data is insufficient.

Clearly distinguish:

-   Verified facts.
-   Calculated indicators.
-   Suggested actions.
-   Incomplete data.

Do not automatically change assignments based on AI suggestions.

AI may recommend a strategy, but management must approve execution.

------------------------------------------------------------------------

# 18. COLLECTION REPORTS

Create the following reports:

1.  City-wise case allocation.
2.  Bucket-wise case allocation.
3.  Executive-wise case allocation.
4.  City-wise DAC collection.
5.  Bucket-wise DAC collection.
6.  Executive-wise DAC collection.
7.  Employee-wise city collection.
8.  Employee-wise bucket collection.
9.  City + bucket collection.
10. ECS by city and bucket.
11. Special by city and bucket.
12. Unpaid cases by city and bucket.
13. Paid cases by city and bucket.
14. Rollback by city and bucket.
15. Released cases by executive.
16. Ready-to-Assign ageing.
17. Ownership duration.
18. Transfer history.
19. Payment attribution history.
20. Allocation performance.
21. Executive workload comparison.
22. Allocation gap analysis.

All case reports must include count and POS.

Payment reports must separately display DAC, ECS and SPECIAL.

Provide date filters, client filters, export and drill-down.

------------------------------------------------------------------------

# 19. EMPLOYEE DASHBOARD

Keep the employee experience simple.

Show:

-   My Active Cases.
-   My Active POS.
-   My DAC Collection.
-   My ECS.
-   My Special.
-   My Pending Release Requests.
-   My Incoming Transfer Requests.
-   My Rollback Cases.

My Cases page:

-   Agreement ID.
-   Customer name.
-   Mobile number.
-   City.
-   Bucket.
-   EMI.
-   POS.
-   Foreclosure amount.
-   Latest feedback.
-   Assignment date.
-   Case status.

Allow employees to search and filter their own cases.

Every record must open a detailed case view with authorized history and
actions.

------------------------------------------------------------------------

# 20. USER INTERFACE AND DESIGN SYSTEM

The interface must be clean, modern, professional and simple.

Avoid clutter, excessive colors, oversized cards and unnecessary
animations.

## Desktop layout

Use:

-   Left sidebar navigation.
-   Top navigation with client selector.
-   Compact KPI cards.
-   Sticky filter panel.
-   Spreadsheet-like data tables.
-   Right-side detail panel or modal for case details where appropriate.
-   Consistent action placement.

## Mobile layout

-   Responsive navigation.
-   Compact cards.
-   Search-first case lists.
-   Touch-friendly controls.
-   Horizontally scrollable tables only when necessary.
-   No broken or overflowing layouts.

## Management navigation

-   Dashboard.
-   Cases.
-   Allocation.
-   Release & Shuffle.
-   Payments.
-   Transfers.
-   Rollback.
-   Reports.
-   Employees.
-   Imports.
-   Audit History.
-   Settings.

## Employee navigation

-   Home.
-   My Cases.
-   Transfers.
-   Release Requests.
-   Collection.
-   Profile.

Use consistent status indicators and clear confirmation dialogs.

Destructive or financial actions must require explicit confirmation.

------------------------------------------------------------------------

# 21. SEARCH AND FILTERING

Global search should support:

-   Agreement ID.
-   Customer name.
-   Mobile number.
-   Executive name.
-   Client.

Apply permission and organization scope before returning results.

Provide advanced filters and saved filters.

Do not load the entire case database into the browser.

Use server-side pagination, sorting and filtering.

Provide a clear active-filter indicator and Reset Filters action.

------------------------------------------------------------------------

# 22. IMPORT AND RECONCILIATION ENGINE

Build reusable import infrastructure.

Every import must support:

1.  File validation.
2.  Column mapping.
3.  Data preview.
4.  Duplicate detection.
5.  Validation.
6.  Error report.
7.  Explicit confirmation.
8.  Transactional processing.
9.  Import history.
10. Audit trail.

Support Excel/CSV master allocation and payment imports.

## Master Allocation import

-   Match using Agreement ID + client + organization.
-   Insert new cases where appropriate.
-   Update permitted case attributes.
-   Preserve historical ownership.
-   Preserve attribute history.
-   Identify duplicate Agreement IDs.
-   Report missing fields.

## Payment import

-   Match Agreement ID.
-   Parse amount accurately.
-   Parse actual payment date and time.
-   Map payment type.
-   Preserve source reference.
-   Require management Paid/Unpaid decision.
-   Identify duplicates.
-   Resolve ownership by actual payment timestamp.
-   Flag attribution exceptions.
-   Never guess missing information.

Do not silently convert invalid dates or amounts.

------------------------------------------------------------------------

# 23. AUDIT AND SECURITY

Every important action must be auditable.

Record:

-   User.
-   Role.
-   Organization.
-   Client.
-   Action.
-   Record ID.
-   Before value.
-   After value.
-   Timestamp.
-   IP address where appropriate.
-   Request reference.

Security requirements:

-   Password hashing using PHP password_hash.
-   Secure authentication.
-   Session expiration.
-   CSRF protection.
-   XSS protection.
-   SQL injection prevention.
-   Rate limiting.
-   Authorization checks on every API endpoint.
-   File type and size validation.
-   Safe upload storage outside public web root where possible.
-   No exposed secrets in frontend code.
-   HTTPS.
-   Secure environment configuration.
-   Backups and restoration procedures.

Never trust frontend permissions.

All financial and ownership rules must be enforced by the backend.

------------------------------------------------------------------------

# 24. PERFORMANCE AND RELIABILITY

The application must handle thousands of cases and hundreds of columns
in source spreadsheets without loading everything into memory
unnecessarily.

Use:

-   Database indexes.
-   Server-side pagination.
-   Efficient aggregation queries.
-   Batch inserts and updates.
-   Streaming or chunked import processing where appropriate.
-   Proper query optimization.
-   Caching only where safe.
-   Cache invalidation after financial or allocation changes.

Avoid N+1 database queries.

Avoid repeated POS aggregation over payment joins.

Build dashboard queries around unique case records and separately
aggregated payment records.

Ensure allocation operations remain safe under simultaneous management
activity.

------------------------------------------------------------------------

# 25. API ARCHITECTURE

Create versioned REST endpoints.

Suggested groups:

`/api/v1/auth/*`

`/api/v1/organizations/*`

`/api/v1/clients/*`

`/api/v1/users/*`

`/api/v1/cases/*`

`/api/v1/ownership/*`

`/api/v1/allocations/*`

`/api/v1/allocation-strategies/*`

`/api/v1/releases/*`

`/api/v1/transfers/*`

`/api/v1/payments/*`

`/api/v1/settlements/*`

`/api/v1/rollback/*`

`/api/v1/dashboard/*`

`/api/v1/reports/*`

`/api/v1/imports/*`

`/api/v1/audit/*`

Provide request/response examples and consistent error handling.

All endpoints must enforce role and client permissions.

------------------------------------------------------------------------

# 26. FINANCIAL AND REPORTING RECONCILIATION

These rules are mandatory.

## POS

For any selected case category:

`POS = SUM(principal_outstanding of unique matching cases)`

Never calculate POS by summing joined payment rows.

## Portfolio

For the same case population:

`Total Cases = Assigned + Unassigned`

Subject to clearly separated settled, restricted and rollback statuses
according to the defined portfolio scope.

## Settlement

Do not automatically classify every case with a payment as settled.

Partial payments remain distinct from full case settlement.

## DAC

`Employee DAC Collection = SUM(confirmed Paid DAC transactions attributed to that employee)`

ECS and SPECIAL must not enter this total.

## Payment attribution

Every payment must be attributed using the actual payment timestamp and
historical ownership interval.

If attribution cannot be proven, classify it as an exception.

## Reporting completeness

Provide explicit Pending, Unknown and Restricted categories where data
is incomplete.

Never hide records merely to make totals reconcile.

------------------------------------------------------------------------

# 27. AUTOMATED TESTING

Build automated tests before production deployment.

Required test categories:

## Ownership tests

-   Initial assignment.
-   Reassignment.
-   Exact transfer timestamp.
-   Ownership interval overlap prevention.
-   Concurrent assignment.
-   Released case reassignment.
-   Historical ownership preservation.

## Payment tests

-   DAC Paid.
-   DAC Unpaid.
-   ECS Paid.
-   Special Paid.
-   Multiple payments for one case.
-   Payments attributed to different historical owners.
-   Missing payment timestamp.
-   Missing ownership interval.
-   Duplicate payment import.
-   Reversal.
-   Partial payment versus full settlement.

## Allocation tests

-   Equal distribution.
-   Round Robin.
-   ABC percentage.
-   Lower/Middle/Upper split.
-   POS-balanced distribution.
-   Weighted distribution.
-   Random shuffle reproducibility.
-   Bucket-wise allocation.
-   City-wise allocation.
-   Capacity constraints.
-   Custom allocation.
-   Hybrid allocation.
-   Atomic batch failure.

## Release tests

-   Employee release request.
-   Management approval.
-   Management rejection.
-   Ready-to-Assign transition.
-   Historical owner preservation.
-   Restricted case exclusion.

## Security tests

-   Employee cannot access another employee's cases.
-   Employee cannot approve own release.
-   Unauthorized client access blocked.
-   Financial changes rejected for employees.
-   API authorization enforced.

## Reporting tests

-   POS not double-counted.
-   Unique case counts.
-   DAC calculation accuracy.
-   ECS and Special exclusion.
-   Paid/Unpaid reconciliation.
-   Dashboard drill-down matches source records.

Provide a test report and clear pass/fail results.

------------------------------------------------------------------------

# 28. DEVELOPMENT PHASES

Develop the application in controlled phases.

## Phase 1 --- Foundation

-   Project structure.
-   Database design.
-   Authentication.
-   Two-role permissions.
-   Organization and client architecture.
-   Employee management.

## Phase 2 --- Case Management

-   Master allocation import.
-   Case register.
-   Search and filters.
-   Case details.
-   Ownership history.

## Phase 3 --- Allocation Engine

-   Manual assignment.
-   Bulk Excel assignment.
-   Bulk paste assignment.
-   Equal distribution.
-   Round Robin.
-   ABC ratios.
-   Lower/Middle/Upper.
-   POS balancing.
-   Weighted allocation.
-   Random shuffle.
-   Bucket and city allocation.
-   Custom and hybrid allocation.
-   Preview and confirmation.
-   Allocation audit.

## Phase 4 --- Release and Transfer

-   Release requests.
-   Management approvals.
-   Ready-to-Assign pool.
-   Shuffle workflow.
-   Transfer requests.
-   Transfer acceptance.

## Phase 5 --- Payments

-   Payment import.
-   Reconciliation.
-   Paid/Unpaid decisions.
-   Ownership-based attribution.
-   DAC/ECS/Special reporting.
-   Financial exception handling.
-   Settlement confirmation.

## Phase 6 --- Rollback

-   Rollback register.
-   Rollback assignments.
-   Rollback history.
-   Financial reversal support.

## Phase 7 --- Intelligence and Reporting

-   Management dashboard.
-   Employee dashboard.
-   Dynamic filters.
-   Drill-down reports.
-   Executive intelligence.
-   Workload balancing.
-   Collection analytics.

## Phase 8 --- Production Readiness

-   Security audit.
-   Performance testing.
-   Financial reconciliation.
-   Backup and restoration.
-   Deployment.
-   Documentation.
-   User acceptance testing.

Do not build all modules as disconnected mockups.

Each phase must use the same database, API architecture and business
rules.

------------------------------------------------------------------------

# 29. DEPLOYMENT AND DOCUMENTATION

Deliver:

1.  Complete source code.
2.  Database schema.
3.  SQL migration scripts.
4.  Seed scripts.
5.  API documentation.
6.  Installation guide.
7.  Hostinger deployment guide.
8.  Environment configuration example.
9.  Backup and restore guide.
10. Admin manual.
11. Employee manual.
12. Automated test report.

Include a secure first-admin setup process.

Do not hardcode production credentials.

Provide clear instructions for importing the first master allocation
file and creating employee accounts.

------------------------------------------------------------------------

# 30. FINAL ACCEPTANCE CRITERIA

The application is not complete until all the following work with real
data:

-   Management can create clients and employees.
-   Management can import master allocation.
-   Cases are stored uniquely.
-   Management can assign cases individually or in bulk.
-   Excel and bulk paste assignments work.
-   All requested distribution algorithms work.
-   Allocation previews accurately predict the committed result.
-   Allocation batches are atomic.
-   Previous ownership history is preserved.
-   Employees can request release.
-   Management can approve or reject release.
-   Approved cases enter Ready to Assign.
-   Management can shuffle and redistribute released cases.
-   Transfer requests work.
-   Payment imports reconcile correctly.
-   Paid/Unpaid decisions are transaction-level.
-   Payment attribution uses historical ownership.
-   DAC, ECS and Special remain separate.
-   Partial payments do not automatically settle cases.
-   Full settlement is a separate management decision.
-   Rollback does not change original collection credit.
-   Dashboards use real database aggregations.
-   Every summary metric drills down to exact source records.
-   POS is never double-counted.
-   Reports export accurate filtered data.
-   All actions have audit history.
-   Both desktop and mobile browsers work properly.
-   Automated tests pass.

## FINAL DEVELOPMENT INSTRUCTION

Build Mahavtaar Intelligent Case Manager as a real, secure, accurate and
scalable business application.

Do not stop after creating the dashboard.

Do not use hardcoded statistics or fake executive names in production.

Do not simulate database operations.

Do not create buttons that do nothing.

Do not bypass business rules in frontend code.

Do not silently discard invalid data.

Do not compromise ownership history or financial attribution.

First establish the architecture, database schema, API contracts and
critical business rules. Then implement the modules phase by phase,
testing each module against real database operations.

**The final objective is one intelligent platform where management can
control the entire case portfolio, distribute work using flexible
algorithms, track every ownership change, accurately attribute every
payment, manage released cases, and understand business performance
without depending on manually maintained Excel files.**
