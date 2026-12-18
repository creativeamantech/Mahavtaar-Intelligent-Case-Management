# Mahavtaar Intelligent Case Manager — Entity-Relationship Architecture

```text
+------------------+       +---------------------+       +---------------------------+
|  organizations   |1-----*|       clients       |1-----*|          cases            |
+------------------+       +---------------------+       +---------------------------+
| id (PK)          |       | id (PK)             |       | id (PK)                   |
| name             |       | organization_id(FK) |       | organization_id (FK)      |
| code (UQ)        |       | code (UQ w/ org)    |       | client_id (FK)            |
+--------+---------+       +----------+----------+       | agreement_id (UQ w/ org+c)|
         |                            |                  | current_owner_id (FK)     |
         |1                           |*                 | principal_outstanding     |
         |                            |                  | case_status / version     |
         v*                           v*                 +-------------+-------------+
+------------------+       +------------------------+                  |
|      users       |1-----*|user_client_permissions |                  |1
+------------------+       +------------------------+                  |
| id (PK)          |       | user_id (FK)           |                  |
| organization_id  |       | client_id (FK)         |                  |
| role_code        |       | can_view / can_manage  |                  v*
| email (UQ)       |       +------------------------+    +---------------------------+
+--------+---------+                                     |  case_ownership_history   |
         |                                               +---------------------------+
         |1                                              | id (PK)                   |
         +----* executive_capacity_settings              | case_id (FK)              |
         |                                               | owner_id (FK)             |
         +----* allocation_batches                       | assigned_at (UTC)         |
         |        |1                                     | released_at (NULL=active) |
         |        +----* allocation_batch_items          | assignment_batch_id (FK)  |
         |        +----* allocation_executives           +-------------+-------------+
         |                                                             |
         |                                                             |1 (interval match)
         v*                                                            v*
+------------------+       +------------------------+    +---------------------------+
|   audit_logs     |       |  case_attributes_hist  |    |   payment_transactions    |
+------------------+       +------------------------+    +---------------------------+
                           | case_id (FK)           |    | id (PK)                   |
                           | attribute_name         |    | case_id (FK)              |
                           | old_value / new_value  |    | source_reference (UQ)     |
                           | effective_from (UTC)   |    | amount DECIMAL(15,2)      |
                           +------------------------+    | payment_type (DAC/ECS/SP) |
                                                         | actual_payment_at (UTC)   |
                                                         | attributed_owner_id (FK)  |
                                                         | ownership_history_id (FK) |
                                                         +---------------------------+
```

## Key Data Integrity Rules

1. **Canonical Uniqueness**: `cases` enforces `UNIQUE(organization_id, client_id, agreement_id)`. Master imports update existing records in-place and append attribute diffs to `case_attributes_history`.
2. **Half-Open Ownership Intervals**: `case_ownership_history` models ownership as `[assigned_at, released_at)`. Active ownership has `released_at IS NULL` (at most one active row per case).
3. **Zero POS Double-Counting**: Every portfolio POS sum queries unique `cases` rows directly (`SUM(principal_outstanding)`), never joining `payment_transactions` in the same sum.
4. **Immutable Financial Attribution**: `payment_transactions.attributed_owner_id` locks to the `case_ownership_history.owner_id` active at `actual_payment_at`.
