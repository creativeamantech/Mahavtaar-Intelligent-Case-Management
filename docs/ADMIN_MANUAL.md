# Administrator & Management Manual

## 1. Initial Setup & Organization Onboarding
1. On initial launch, complete the **First-Admin Setup Wizard** with your Organization Name, Administrator Name, Email, and a strong password (8+ characters).
2. Navigate to **Clients & Users** to:
   - Create one or more lender **Clients** (e.g., `IDFC FIRST`, `HDFC`, `Bajaj`).
   - Add **Employee Executives** and assign their authorized clients, eligible cities, eligible buckets, max active case capacity, max active POS limit, and default weight.
3. Optional Demo Mode: From **Overview**, use **Load Demo Portfolio** to inspect sample data across all modules. Click **Clear Demo Data** before loading real customer portfolios.

---

## 2. Importing Cases (Master Allocation Upload)
1. Open **Master Upload**.
2. Select the target **Client** and download the CSV template if needed.
3. Upload `.csv`, `.xls`, or `.xlsx`.
4. Verify automatic column mapping (`Agreement ID`, `Customer Name`, `Mobile Number`, `City`, `Bucket`, `EMI`, `POS`, `Foreclosure Amount`, `Case Age Days`) and run **Validate Rows**.
5. Review **Insert vs Update** counts and download any row-level error CSV.
6. Commit the batch. Existing `current_owner_id`, lock status, and payment history are always preserved on updates, while attribute changes are logged in `case_attributes_history`.

---

## 3. Allocating Cases (Smart Allocation & Bulk Assign)
### Smart Allocation (12 Algorithms)
1. Open **Smart Allocation** and choose a **Client** and target selection filters (Unassigned/Ready Pool/All, Bucket, City, POS/EMI/Foreclosure/Age ranges, or pasted Agreement IDs).
2. Select an algorithm:
   - **Equal Distribution**, **Round Robin** (custom start executive), **ABC Ratio** (exact 100% split), **Weighted**, **Custom Explicit Counts/POS**
   - **Lower / Middle / Upper Tiering** (POS / EMI / Foreclosure / Age, Quantile or Threshold)
   - **POS Balanced Distribution** (Batch Only or Total Active Workload)
   - **Random Shuffle** (deterministic seed recorded for audit replay)
   - **Bucket-Wise**, **City-Wise**, **Capacity-Based**, and **Hybrid Multi-Stage**
3. Select eligible executives and click **Generate Preview**.
4. Inspect per-executive workload impact and **Commit Allocation** (protected by optimistic case version checks and atomic transactions). Save recurring configurations as reusable **Strategies**.

### Bulk Excel / Paste Assignment
- Use **Bulk Assign** to paste `Agreement ID, Executive Name` rows or upload a two-column spreadsheet, validate exclusions (settled/locked/pending release), optionally strip invalid rows, and commit atomically.

---

## 4. Releases & Ready-to-Assign Pool
- Review employee release submissions under **Release & Pool**.
- **Approve** to close the employee's `[assigned_at, released_at)` interval, log `case_release_history`, clear `current_owner_id`, and route eligible cases into **Ready to Assign** (or **Restricted / Under Review** if locked/settled).
- **Reject** or **Request Clarification** to return the case to `Active` with the executive.
- Configure organization-wide dropdown release reasons in the **Release Reasons** tab.

---

## 5. Transfers & Direct Reassignment
- **Employee Transfer Approvals**: Management can only **Approve** transfers after the receiving employee has clicked **Accept**. Approval atomically switches ownership while preserving past ownership history.
- **Direct Reassignment**: Management can directly reassign active unlocked cases to another authorized active executive without waiting for recipient acceptance.

---

## 6. Payments, Settlement Confirmation & Rollback
1. Open **Payments** -> select Client -> upload Payment CSV/XLSX (`Agreement ID`, `Source Reference`, `Amount`, `Payment Type` [`DAC`/`ECS`/`SPECIAL`], `Actual Payment Date`, `Actual Payment Time`).
2. Review any **Unattributed / Ambiguous Ownership Exceptions** and resolve them explicitly to the responsible executive.
3. Mark pending transactions **Paid** or **Unpaid**, or **Reverse** bounced/invalid entries with mandatory remarks.
4. For cases with confirmed full closure (shown in **Pending Settlement Review**), click **Confirm Full Settlement** to mark `Already Paid` / `Settled` and lock the case.
5. **Rollback**: Under **Rollback**, assign any `Already Paid` case needing post-settlement exception follow-up to a Rollback executive without changing original DAC payment credit.

---

## 7. Management Overview, Reports & Database Intelligence
- **Overview (17 KPIs)**: Filter strictly down the 4-tier hierarchy (`Assigned / Unassigned -> Bucket -> City -> Executive`) plus `Paid / Unpaid`. Click any KPI card or breakdown row to jump straight to matching cases.
- **Reports & Intelligence**: Execute and export CSVs across all **22 Collection Reports** and inspect SQL-backed insights tagged as `Verified Fact`, `Calculated Indicator`, `Suggested Action`, or `Incomplete Data` with direct Agreement ID links.
