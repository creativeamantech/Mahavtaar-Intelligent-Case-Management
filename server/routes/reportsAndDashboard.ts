import { Router } from 'express';
import { db, nowUtcIso } from '../db.ts';
import {
  getAuthorizedClientIds,
  requireAuth,
  requireRole,
  sanitizeCsvCell,
  userCanAccessClient,
} from '../security.ts';
import type { AuthedRequest } from '../security.ts';
import { auditFromReq } from '../audit.ts';

export const dashboardRouter = Router();
export const reportsRouter = Router();

dashboardRouter.use(requireAuth);
reportsRouter.use(requireAuth);

const FULLY_SETTLED_EXPR =
  "(c.settlement_status = 'FULLY_SETTLED' OR c.case_status = 'Closed Settled')";

const PARTIALLY_PAID_EXPR = "(c.settlement_status = 'PARTIALLY_PAID')";

const PENDING_SETTLEMENT_EXPR = "(c.settlement_status = 'PENDING_SETTLEMENT_REVIEW')";

const UNPAID_CASE_EXPR = "(c.settlement_status = 'UNPAID')";

const PENDING_REVIEW_CASE_EXPR =
  `((NOT ${FULLY_SETTLED_EXPR}) AND (${PENDING_SETTLEMENT_EXPR} OR EXISTS (SELECT 1 FROM payment_transactions pt WHERE pt.case_id = c.id AND pt.decision = 'PENDING_REVIEW')))`;

function resolveClientScope(req: AuthedRequest) {
  const user = req.user!;
  const authorizedIds = getAuthorizedClientIds(user);
  const clientIdParam = req.query.clientId ? Number(req.query.clientId) : null;
  if (clientIdParam) {
    if (!userCanAccessClient(user, clientIdParam)) {
      return { error: 'Forbidden: unauthorized client scope.', scopeClients: [] as number[] };
    }
    return { error: null, scopeClients: [clientIdParam] };
  }
  return { error: null, scopeClients: authorizedIds };
}

function buildManagementScope(req: AuthedRequest) {
  const user = req.user!;
  const { error, scopeClients } = resolveClientScope(req);
  if (error || scopeClients.length === 0) {
    return {
      error,
      scopeClients,
      whereSql: '1 = 0',
      params: [] as (string | number)[],
      assignedState: '',
      bucket: '',
      city: '',
      executiveId: null as number | null,
      paidState: '',
    };
  }

  const ph = scopeClients.map(() => '?').join(',');
  const where: string[] = ['c.organization_id = ?', `c.client_id IN (${ph})`];
  const params: (string | number)[] = [user.organization_id, ...scopeClients];

  const assignedState = String(req.query.assignedState || '').toUpperCase();
  if (assignedState === 'ASSIGNED') {
    where.push('c.current_owner_id IS NOT NULL');
  } else if (assignedState === 'UNASSIGNED') {
    where.push('c.current_owner_id IS NULL');
  }

  const bucket = String(req.query.bucket || '').trim();
  if (bucket) {
    where.push('c.bucket = ?');
    params.push(bucket);
  }

  const city = String(req.query.city || '').trim();
  if (city) {
    where.push('c.city = ?');
    params.push(city);
  }

  // Executive selection is strictly allowed ONLY when Assigned is selected (or not Unassigned)
  const rawExec = req.query.executiveId ? Number(req.query.executiveId) : null;
  const executiveId = assignedState === 'UNASSIGNED' ? null : rawExec;
  if (executiveId) {
    where.push('c.current_owner_id = ?');
    params.push(executiveId);
  }

  const paidState = String(req.query.paidState || '').toUpperCase();
  if (paidState === 'FULLY_SETTLED' || paidState === 'PAID') {
    where.push(FULLY_SETTLED_EXPR);
  } else if (paidState === 'PARTIALLY_PAID') {
    where.push(PARTIALLY_PAID_EXPR);
  } else if (paidState === 'PENDING_SETTLEMENT_REVIEW' || paidState === 'PENDING_SETTLEMENT') {
    where.push(PENDING_SETTLEMENT_EXPR);
  } else if (paidState === 'UNPAID') {
    where.push(UNPAID_CASE_EXPR);
  } else if (paidState === 'NOT_SETTLED') {
    where.push(`(NOT ${FULLY_SETTLED_EXPR})`);
  } else if (paidState === 'DISCREPANCY') {
    where.push('c.settlement_discrepancy_flag = 1');
  }

  return {
    error: null,
    scopeClients,
    whereSql: where.join(' AND '),
    params,
    assignedState,
    bucket,
    city,
    executiveId,
    paidState,
  };
}

// 17-KPI Management Dashboard with 4-tier cascading hierarchy
dashboardRouter.get('/management', requireRole('MANAGEMENT'), (req: AuthedRequest, res) => {
  const user = req.user!;
  const scope = buildManagementScope(req);
  if (scope.error) {
    res.status(403).json({ error: scope.error });
    return;
  }
  if (scope.scopeClients.length === 0) {
    res.json({
      kpis: {
        totalCases: 0,
        totalPosPaise: 0,
        assignedCases: 0,
        assignedPosPaise: 0,
        unassignedCases: 0,
        unassignedPosPaise: 0,
        paidCases: 0,
        paidPosPaise: 0,
        fullySettledCases: 0,
        fullySettledPosPaise: 0,
        partiallyPaidCases: 0,
        partiallyPaidPosPaise: 0,
        unpaidCases: 0,
        unpaidPosPaise: 0,
        pendingSettlementReviewCases: 0,
        pendingSettlementReviewPosPaise: 0,
        discrepancyCasesCount: 0,
        readyToAssignCases: 0,
        readyToAssignPosPaise: 0,
        releaseRequestsCount: 0,
        rollbackCases: 0,
        rollbackPosPaise: 0,
        restrictedCases: 0,
        restrictedPosPaise: 0,
        totalDacPaise: 0,
        totalEcsPaise: 0,
        totalSpecialPaise: 0,
        pendingPaymentDecisionsCount: 0,
        unattributedPaymentsCount: 0,
        activeClients: 0,
        activeExecutives: 0,
      },
      facets: { buckets: [], cities: [], executives: [] },
      hierarchyLevel: 'ALLOCATION_STATE',
      breakdownRows: [],
      recentBatches: [],
    });
    return;
  }

  const ph = scope.scopeClients.map(() => '?').join(',');

  // All Case & POS KPIs calculated strictly from unique cases rows (zero payment-join multiplication)
  const caseKpis = db
    .prepare(
      `SELECT
         COUNT(*) AS totalCases,
         COALESCE(SUM(c.principal_outstanding_paise), 0) AS totalPosPaise,
         SUM(CASE WHEN c.current_owner_id IS NOT NULL THEN 1 ELSE 0 END) AS assignedCases,
         COALESCE(SUM(CASE WHEN c.current_owner_id IS NOT NULL THEN c.principal_outstanding_paise ELSE 0 END), 0) AS assignedPosPaise,
         SUM(CASE WHEN c.current_owner_id IS NULL THEN 1 ELSE 0 END) AS unassignedCases,
         COALESCE(SUM(CASE WHEN c.current_owner_id IS NULL THEN c.principal_outstanding_paise ELSE 0 END), 0) AS unassignedPosPaise,
         SUM(CASE WHEN ${FULLY_SETTLED_EXPR} THEN 1 ELSE 0 END) AS fullySettledCases,
         COALESCE(SUM(CASE WHEN ${FULLY_SETTLED_EXPR} THEN c.principal_outstanding_paise ELSE 0 END), 0) AS fullySettledPosPaise,
         SUM(CASE WHEN ${PARTIALLY_PAID_EXPR} THEN 1 ELSE 0 END) AS partiallyPaidCases,
         COALESCE(SUM(CASE WHEN ${PARTIALLY_PAID_EXPR} THEN c.principal_outstanding_paise ELSE 0 END), 0) AS partiallyPaidPosPaise,
         SUM(CASE WHEN ${UNPAID_CASE_EXPR} THEN 1 ELSE 0 END) AS unpaidCases,
         COALESCE(SUM(CASE WHEN ${UNPAID_CASE_EXPR} THEN c.principal_outstanding_paise ELSE 0 END), 0) AS unpaidPosPaise,
         SUM(CASE WHEN ${PENDING_SETTLEMENT_EXPR} THEN 1 ELSE 0 END) AS pendingSettlementReviewCases,
         COALESCE(SUM(CASE WHEN ${PENDING_SETTLEMENT_EXPR} THEN c.principal_outstanding_paise ELSE 0 END), 0) AS pendingSettlementReviewPosPaise,
         SUM(CASE WHEN c.settlement_discrepancy_flag = 1 THEN 1 ELSE 0 END) AS discrepancyCasesCount,
         SUM(CASE WHEN c.case_status = 'Ready to Assign' THEN 1 ELSE 0 END) AS readyToAssignCases,
         COALESCE(SUM(CASE WHEN c.case_status = 'Ready to Assign' THEN c.principal_outstanding_paise ELSE 0 END), 0) AS readyToAssignPosPaise,
         SUM(CASE WHEN c.case_status IN ('Rollback Assigned', 'Rollback Closed') THEN 1 ELSE 0 END) AS rollbackCases,
         COALESCE(SUM(CASE WHEN c.case_status IN ('Rollback Assigned', 'Rollback Closed') THEN c.principal_outstanding_paise ELSE 0 END), 0) AS rollbackPosPaise,
         SUM(CASE WHEN c.case_status = 'Restricted / Under Review' THEN 1 ELSE 0 END) AS restrictedCases,
         COALESCE(SUM(CASE WHEN c.case_status = 'Restricted / Under Review' THEN c.principal_outstanding_paise ELSE 0 END), 0) AS restrictedPosPaise
       FROM cases c
       WHERE ${scope.whereSql}`
    )
    .get(...scope.params) as Record<string, number>;

  // Separate Payment Aggregation (DAC / ECS / SPECIAL kept strictly distinct)
  const payFilterSql =
    `pt.case_id IN (SELECT c.id FROM cases c WHERE ${scope.whereSql})`;
  const payKpis = db
    .prepare(
      `SELECT
         COALESCE(SUM(CASE WHEN pt.decision = 'PAID' AND pt.payment_type = 'DAC' THEN pt.amount_paise ELSE 0 END), 0) AS totalDacPaise,
         COALESCE(SUM(CASE WHEN pt.decision = 'PAID' AND pt.payment_type = 'ECS' THEN pt.amount_paise ELSE 0 END), 0) AS totalEcsPaise,
         COALESCE(SUM(CASE WHEN pt.decision = 'PAID' AND pt.payment_type = 'SPECIAL' THEN pt.amount_paise ELSE 0 END), 0) AS totalSpecialPaise,
         SUM(CASE WHEN pt.decision = 'PENDING_REVIEW' THEN 1 ELSE 0 END) AS pendingPaymentDecisionsCount,
         SUM(CASE WHEN pt.attribution_status != 'ATTRIBUTED' THEN 1 ELSE 0 END) AS unattributedPaymentsCount
       FROM payment_transactions pt
       WHERE pt.organization_id = ? AND ${payFilterSql}`
    )
    .get(user.organization_id, ...scope.params) as Record<string, number>;

  const releaseRequestsCount = (
    db
      .prepare(
        `SELECT COUNT(*) AS cnt FROM case_release_requests rr
         JOIN cases c ON c.id = rr.case_id
         WHERE rr.status = 'PENDING' AND ${scope.whereSql}`
      )
      .get(...scope.params) as { cnt: number }
  ).cnt;

  const activeExecutives = (
    db
      .prepare(
        "SELECT COUNT(*) AS cnt FROM users WHERE organization_id = ? AND role_code = 'EMPLOYEE' AND is_active = 1"
      )
      .get(user.organization_id) as { cnt: number }
  ).cnt;

  // Cascading facets following strict 4-tier order: Assigned/Unassigned -> Bucket -> City -> Executive
  const facetBaseWhere: string[] = ['c.organization_id = ?', `c.client_id IN (${ph})`];
  const facetBaseParams: (string | number)[] = [user.organization_id, ...scope.scopeClients];
  if (scope.assignedState === 'ASSIGNED') facetBaseWhere.push('c.current_owner_id IS NOT NULL');
  if (scope.assignedState === 'UNASSIGNED') facetBaseWhere.push('c.current_owner_id IS NULL');

  const buckets = (
    db
      .prepare(
        `SELECT DISTINCT c.bucket FROM cases c
         WHERE ${facetBaseWhere.join(' AND ')} AND c.bucket IS NOT NULL AND c.bucket != ''
         ORDER BY c.bucket ASC`
      )
      .all(...facetBaseParams) as { bucket: string }[]
  ).map((r) => r.bucket);

  const cityWhere = [...facetBaseWhere];
  const cityParams = [...facetBaseParams];
  if (scope.bucket) {
    cityWhere.push('c.bucket = ?');
    cityParams.push(scope.bucket);
  }
  const cities = (
    db
      .prepare(
        `SELECT DISTINCT c.city FROM cases c
         WHERE ${cityWhere.join(' AND ')} AND c.city IS NOT NULL AND c.city != ''
         ORDER BY c.city ASC`
      )
      .all(...cityParams) as { city: string }[]
  ).map((r) => r.city);

  let executives: Array<{ id: number; name: string }> = [];
  if (scope.assignedState === 'ASSIGNED') {
    const execWhere = [...cityWhere, 'c.current_owner_id IS NOT NULL'];
    const execParams = [...cityParams];
    if (scope.city) {
      execWhere.push('c.city = ?');
      execParams.push(scope.city);
    }
    executives = db
      .prepare(
        `SELECT DISTINCT u.id, u.name
         FROM cases c
         JOIN users u ON u.id = c.current_owner_id
         WHERE ${execWhere.join(' AND ')}
         ORDER BY u.name ASC`
      )
      .all(...execParams) as Array<{ id: number; name: string }>;
  }

  // Hierarchical drill-down breakdown level
  let hierarchyLevel = 'ALLOCATION_STATE';
  let groupExpr = "CASE WHEN c.current_owner_id IS NOT NULL THEN 'Assigned' ELSE 'Unassigned' END";
  let joinClause = '';
  if (scope.assignedState && !scope.bucket) {
    hierarchyLevel = 'BUCKET';
    groupExpr = "COALESCE(NULLIF(c.bucket, ''), 'Unspecified')";
  } else if (scope.bucket && !scope.city) {
    hierarchyLevel = 'CITY';
    groupExpr = "COALESCE(NULLIF(c.city, ''), 'Unspecified')";
  } else if (scope.city && scope.assignedState !== 'UNASSIGNED' && !scope.executiveId) {
    hierarchyLevel = 'EXECUTIVE';
    joinClause = 'LEFT JOIN users u ON u.id = c.current_owner_id';
    groupExpr = "COALESCE(u.name, 'Unassigned')";
  } else if (scope.executiveId || (scope.city && scope.assignedState === 'UNASSIGNED')) {
    hierarchyLevel = 'SETTLEMENT_STATE';
    groupExpr = `CASE
      WHEN ${FULLY_SETTLED_EXPR} THEN 'FULLY_SETTLED'
      WHEN ${PENDING_SETTLEMENT_EXPR} THEN 'PENDING_SETTLEMENT_REVIEW'
      WHEN ${PARTIALLY_PAID_EXPR} THEN 'PARTIALLY_PAID'
      ELSE 'UNPAID'
    END`;
  }

  const breakdownRows = db
    .prepare(
      `SELECT ${groupExpr} AS label,
              COUNT(*) AS totalCases,
              COALESCE(SUM(c.principal_outstanding_paise), 0) AS totalPosPaise,
              SUM(CASE WHEN ${FULLY_SETTLED_EXPR} THEN 1 ELSE 0 END) AS paidCases,
              COALESCE(SUM(CASE WHEN ${FULLY_SETTLED_EXPR} THEN c.principal_outstanding_paise ELSE 0 END), 0) AS paidPosPaise,
              SUM(CASE WHEN ${PARTIALLY_PAID_EXPR} THEN 1 ELSE 0 END) AS partiallyPaidCases,
              COALESCE(SUM(CASE WHEN ${PARTIALLY_PAID_EXPR} THEN c.principal_outstanding_paise ELSE 0 END), 0) AS partiallyPaidPosPaise,
              SUM(CASE WHEN ${UNPAID_CASE_EXPR} THEN 1 ELSE 0 END) AS unpaidCases,
              COALESCE(SUM(CASE WHEN ${UNPAID_CASE_EXPR} THEN c.principal_outstanding_paise ELSE 0 END), 0) AS unpaidPosPaise,
              SUM(CASE WHEN ${PENDING_REVIEW_CASE_EXPR} THEN 1 ELSE 0 END) AS pendingReviewCases,
              COALESCE(SUM(CASE WHEN ${PENDING_REVIEW_CASE_EXPR} THEN c.principal_outstanding_paise ELSE 0 END), 0) AS pendingReviewPosPaise
       FROM cases c
       ${joinClause}
       WHERE ${scope.whereSql}
       GROUP BY ${groupExpr}
       ORDER BY totalPosPaise DESC`
    )
    .all(...scope.params) as Array<Record<string, unknown>>;

  // Attach executiveId lookup if hierarchyLevel is EXECUTIVE
  const execLookup = new Map<string, number>();
  if (hierarchyLevel === 'EXECUTIVE') {
    for (const e of executives) execLookup.set(e.name, e.id);
  }

  const cleanBreakdown = breakdownRows.map((row) => ({
    label: String(row.label),
    executiveId: hierarchyLevel === 'EXECUTIVE' ? (execLookup.get(String(row.label)) ?? null) : null,
    totalCases: Number(row.totalCases || 0),
    totalPosPaise: Number(row.totalPosPaise || 0),
    paidCases: Number(row.paidCases || 0),
    paidPosPaise: Number(row.paidPosPaise || 0),
    partiallyPaidCases: Number(row.partiallyPaidCases || 0),
    partiallyPaidPosPaise: Number(row.partiallyPaidPosPaise || 0),
    unpaidCases: Number(row.unpaidCases || 0),
    unpaidPosPaise: Number(row.unpaidPosPaise || 0),
    pendingReviewCases: Number(row.pendingReviewCases || 0),
    pendingReviewPosPaise: Number(row.pendingReviewPosPaise || 0),
  }));

  const recentBatches = db
    .prepare(
      `SELECT ab.id, ab.method, ab.import_method, ab.total_cases, ab.total_pos_paise, ab.status, ab.created_at,
              u.name AS operator_name, cl.name AS client_name
       FROM allocation_batches ab
       JOIN users u ON u.id = ab.operator_id
       JOIN clients cl ON cl.id = ab.client_id
       WHERE ab.organization_id = ? AND ab.client_id IN (${ph})
       ORDER BY ab.id DESC LIMIT 6`
    )
    .all(user.organization_id, ...scope.scopeClients);

  res.json({
    kpis: {
      totalCases: Number(caseKpis.totalCases || 0),
      totalPosPaise: Number(caseKpis.totalPosPaise || 0),
      assignedCases: Number(caseKpis.assignedCases || 0),
      assignedPosPaise: Number(caseKpis.assignedPosPaise || 0),
      unassignedCases: Number(caseKpis.unassignedCases || 0),
      unassignedPosPaise: Number(caseKpis.unassignedPosPaise || 0),
      paidCases: Number(caseKpis.fullySettledCases || 0),
      paidPosPaise: Number(caseKpis.fullySettledPosPaise || 0),
      fullySettledCases: Number(caseKpis.fullySettledCases || 0),
      fullySettledPosPaise: Number(caseKpis.fullySettledPosPaise || 0),
      partiallyPaidCases: Number(caseKpis.partiallyPaidCases || 0),
      partiallyPaidPosPaise: Number(caseKpis.partiallyPaidPosPaise || 0),
      unpaidCases: Number(caseKpis.unpaidCases || 0),
      unpaidPosPaise: Number(caseKpis.unpaidPosPaise || 0),
      pendingSettlementReviewCases: Number(caseKpis.pendingSettlementReviewCases || 0),
      pendingSettlementReviewPosPaise: Number(caseKpis.pendingSettlementReviewPosPaise || 0),
      discrepancyCasesCount: Number(caseKpis.discrepancyCasesCount || 0),
      readyToAssignCases: Number(caseKpis.readyToAssignCases || 0),
      readyToAssignPosPaise: Number(caseKpis.readyToAssignPosPaise || 0),
      releaseRequestsCount,
      rollbackCases: Number(caseKpis.rollbackCases || 0),
      rollbackPosPaise: Number(caseKpis.rollbackPosPaise || 0),
      restrictedCases: Number(caseKpis.restrictedCases || 0),
      restrictedPosPaise: Number(caseKpis.restrictedPosPaise || 0),
      totalDacPaise: Number(payKpis.totalDacPaise || 0),
      totalEcsPaise: Number(payKpis.totalEcsPaise || 0),
      totalSpecialPaise: Number(payKpis.totalSpecialPaise || 0),
      pendingPaymentDecisionsCount: Number(payKpis.pendingPaymentDecisionsCount || 0),
      unattributedPaymentsCount: Number(payKpis.unattributedPaymentsCount || 0),
      activeClients: scope.scopeClients.length,
      activeExecutives,
    },
    facets: { buckets, cities, executives },
    hierarchyLevel,
    breakdownRows: cleanBreakdown,
    recentBatches,
  });
});

// 8-KPI Employee Dashboard
dashboardRouter.get('/employee', (req: AuthedRequest, res) => {
  const user = req.user!;
  const { error, scopeClients } = resolveClientScope(req);
  if (error) {
    res.status(403).json({ error });
    return;
  }
  if (scopeClients.length === 0) {
    res.json({
      kpis: {
        myActiveCases: 0,
        myActivePosPaise: 0,
        myDacCollectionPaise: 0,
        myEcsPaise: 0,
        mySpecialPaise: 0,
        myPendingReleaseRequests: 0,
        myIncomingTransferRequests: 0,
        myRollbackCases: 0,
      },
      bucketBreakdown: [],
      recentPayments: [],
    });
    return;
  }

  const ph = scopeClients.map(() => '?').join(',');
  const activeStats = db
    .prepare(
      `SELECT COUNT(*) AS cnt, COALESCE(SUM(principal_outstanding_paise), 0) AS pos
       FROM cases
       WHERE organization_id = ? AND client_id IN (${ph})
         AND current_owner_id = ? AND case_status IN ('Active', 'Release Requested')`
    )
    .get(user.organization_id, ...scopeClients, user.id) as { cnt: number; pos: number };

  const payStats = db
    .prepare(
      `SELECT
         COALESCE(SUM(CASE WHEN decision = 'PAID' AND payment_type = 'DAC' THEN amount_paise ELSE 0 END), 0) AS dac,
         COALESCE(SUM(CASE WHEN decision = 'PAID' AND payment_type = 'ECS' THEN amount_paise ELSE 0 END), 0) AS ecs,
         COALESCE(SUM(CASE WHEN decision = 'PAID' AND payment_type = 'SPECIAL' THEN amount_paise ELSE 0 END), 0) AS spl
       FROM payment_transactions
       WHERE organization_id = ? AND client_id IN (${ph}) AND attributed_owner_id = ?`
    )
    .get(user.organization_id, ...scopeClients, user.id) as { dac: number; ecs: number; spl: number };

  const relCnt = (
    db
      .prepare(
        `SELECT COUNT(*) AS cnt FROM case_release_requests
         WHERE organization_id = ? AND client_id IN (${ph}) AND employee_id = ? AND status = 'PENDING'`
      )
      .get(user.organization_id, ...scopeClients, user.id) as { cnt: number }
  ).cnt;

  const trfCnt = (
    db
      .prepare(
        `SELECT COUNT(*) AS cnt FROM case_transfer_requests
         WHERE organization_id = ? AND client_id IN (${ph}) AND receiving_employee_id = ? AND status = 'PENDING_ACCEPTANCE'`
      )
      .get(user.organization_id, ...scopeClients, user.id) as { cnt: number }
  ).cnt;

  const rbCnt = (
    db
      .prepare(
        `SELECT COUNT(*) AS cnt FROM rollback_cases
         WHERE organization_id = ? AND client_id IN (${ph}) AND rollback_owner_id = ? AND rollback_status != 'CLOSED'`
      )
      .get(user.organization_id, ...scopeClients, user.id) as { cnt: number }
  ).cnt;

  const bucketBreakdown = db
    .prepare(
      `SELECT COALESCE(NULLIF(bucket, ''), 'Unspecified') AS bucket,
              COUNT(*) AS case_count,
              COALESCE(SUM(principal_outstanding_paise), 0) AS pos_paise
       FROM cases
       WHERE organization_id = ? AND client_id IN (${ph})
         AND current_owner_id = ? AND case_status IN ('Active', 'Release Requested')
       GROUP BY COALESCE(NULLIF(bucket, ''), 'Unspecified')
       ORDER BY pos_paise DESC`
    )
    .all(user.organization_id, ...scopeClients, user.id);

  const recentPayments = db
    .prepare(
      `SELECT pt.id, pt.agreement_id, pt.source_reference, pt.amount_paise, pt.payment_type,
              pt.actual_payment_at, pt.decision, c.customer_name, cl.name AS client_name
       FROM payment_transactions pt
       JOIN cases c ON c.id = pt.case_id
       JOIN clients cl ON cl.id = pt.client_id
       WHERE pt.organization_id = ? AND pt.client_id IN (${ph}) AND pt.attributed_owner_id = ?
       ORDER BY pt.actual_payment_at DESC LIMIT 8`
    )
    .all(user.organization_id, ...scopeClients, user.id);

  res.json({
    kpis: {
      myActiveCases: activeStats.cnt || 0,
      myActivePosPaise: activeStats.pos || 0,
      myDacCollectionPaise: payStats.dac || 0,
      myEcsPaise: payStats.ecs || 0,
      mySpecialPaise: payStats.spl || 0,
      myPendingReleaseRequests: relCnt,
      myIncomingTransferRequests: trfCnt,
      myRollbackCases: rbCnt,
    },
    bucketBreakdown,
    recentPayments,
  });
});

// =========================================================================
// 22 COLLECTION REPORTS + INTELLIGENCE & ANALYTICS (Management Only)
// =========================================================================

interface ReportDef {
  key: string;
  title: string;
  category: 'Allocation' | 'Collection' | 'Lifecycle' | 'Performance';
  description: string;
}

const REPORT_CATALOG: ReportDef[] = [
  { key: 'city_allocation', title: '1. City-Wise Case Allocation', category: 'Allocation', description: 'Unique case count and POS grouped by city and assignment state.' },
  { key: 'bucket_allocation', title: '2. Bucket-Wise Case Allocation', category: 'Allocation', description: 'Unique case count and POS grouped by delinquency bucket.' },
  { key: 'executive_allocation', title: '3. Executive-Wise Case Allocation', category: 'Allocation', description: 'Active assigned case count, POS, and capacity utilization per executive.' },
  { key: 'city_dac', title: '4. City-Wise DAC Collection', category: 'Collection', description: 'Confirmed Paid DAC collection by city (ECS & Special strictly excluded).' },
  { key: 'bucket_dac', title: '5. Bucket-Wise DAC Collection', category: 'Collection', description: 'Confirmed Paid DAC collection by delinquency bucket.' },
  { key: 'executive_dac', title: '6. Executive-Wise DAC Collection', category: 'Collection', description: 'Historical ownership-attributed Paid DAC credit per executive (ECS/Special separated).' },
  { key: 'employee_city_collection', title: '7. Employee-Wise City Collection', category: 'Collection', description: 'Paid DAC, ECS, and Special breakdown per executive and city.' },
  { key: 'employee_bucket_collection', title: '8. Employee-Wise Bucket Collection', category: 'Collection', description: 'Paid DAC, ECS, and Special breakdown per executive and bucket.' },
  { key: 'city_bucket_collection', title: '9. City + Bucket Collection', category: 'Collection', description: 'Combined City x Bucket unique case POS with separate DAC, ECS, and Special totals.' },
  { key: 'ecs_city_bucket', title: '10. ECS by City and Bucket', category: 'Collection', description: 'Confirmed Paid ECS mandate collections grouped by city and bucket.' },
  { key: 'special_city_bucket', title: '11. Special by City and Bucket', category: 'Collection', description: 'Confirmed Paid Special/Settlement collections grouped by city and bucket.' },
  { key: 'unpaid_city_bucket', title: '12. Unsettled & Unpaid Cases by City and Bucket', category: 'Lifecycle', description: 'Unique unsettled cases (UNPAID, PARTIALLY_PAID, PENDING_SETTLEMENT_REVIEW) and POS exposure grouped by city and bucket.' },
  { key: 'paid_city_bucket', title: '13. Fully Settled Cases by City and Bucket', category: 'Lifecycle', description: 'Unique Management-confirmed FULLY_SETTLED case count and POS grouped by city and bucket (partial payments excluded).' },
  { key: 'rollback_city_bucket', title: '14. Rollback by City and Bucket', category: 'Lifecycle', description: 'Post-settlement rollback exception cases and POS by city and bucket.' },
  { key: 'released_by_executive', title: '15. Released Cases by Executive', category: 'Lifecycle', description: 'Approved case releases grouped by previous executive and release reason.' },
  { key: 'ready_to_assign_ageing', title: '16. Ready-to-Assign Ageing', category: 'Lifecycle', description: 'Eligible pool cases waiting for shuffle ordered by release ageing.' },
  { key: 'ownership_duration', title: '17. Ownership Duration', category: 'Lifecycle', description: 'Historical and open ownership intervals with exact duration in days.' },
  { key: 'transfer_history', title: '18. Transfer History', category: 'Lifecycle', description: 'Audit register of employee transfer requests, acceptances, and approvals.' },
  { key: 'payment_attribution_history', title: '19. Payment Attribution History', category: 'Collection', description: 'Transaction-level payment log showing timestamp-based ownership resolution.' },
  { key: 'allocation_performance', title: '20. Allocation Performance', category: 'Performance', description: 'Smart Distribution batch execution history with algorithm and POS summary.' },
  { key: 'executive_workload_comparison', title: '21. Executive Workload Comparison', category: 'Performance', description: 'Side-by-side active cases, active POS, capacity headroom, and DAC yield.' },
  { key: 'allocation_gap_analysis', title: '22. Allocation Gap Analysis', category: 'Performance', description: 'City x Bucket matrix highlighting unassigned and Ready-to-Assign POS gaps.' },
];

reportsRouter.get('/catalog', requireRole('MANAGEMENT'), (_req, res) => {
  res.json({ reports: REPORT_CATALOG });
});

// DB-Derived Intelligence & Analytics (no fake heuristics, explicit fact/indicator/action/incomplete)
reportsRouter.get('/intelligence', requireRole('MANAGEMENT'), (req: AuthedRequest, res) => {
  const user = req.user!;
  const { error, scopeClients } = resolveClientScope(req);
  if (error) {
    res.status(403).json({ error });
    return;
  }
  if (scopeClients.length === 0) {
    res.json({ insights: [], generatedAt: nowUtcIso() });
    return;
  }

  const ph = scopeClients.map(() => '?').join(',');
  const orgId = user.organization_id;
  const insights: Array<{
    id: string;
    category: 'Verified Fact' | 'Calculated Indicator' | 'Suggested Action' | 'Incomplete Data';
    title: string;
    summary: string;
    metricValue: string;
    agreementIds: string[];
    actionTarget?: string;
  }> = [];

  // 1. City with highest unsettled POS (Verified Fact)
  const topUnpaidCity = db
    .prepare(
      `SELECT COALESCE(NULLIF(c.city, ''), 'Unspecified') AS city,
              COUNT(*) AS cnt, COALESCE(SUM(c.principal_outstanding_paise), 0) AS pos
       FROM cases c
       WHERE c.organization_id = ? AND c.client_id IN (${ph}) AND (NOT ${FULLY_SETTLED_EXPR})
       GROUP BY COALESCE(NULLIF(c.city, ''), 'Unspecified')
       ORDER BY pos DESC LIMIT 1`
    )
    .get(orgId, ...scopeClients) as { city: string; cnt: number; pos: number } | undefined;

  if (topUnpaidCity && topUnpaidCity.cnt > 0) {
    const aggs = (
      db
        .prepare(
          `SELECT c.agreement_id FROM cases c
           WHERE c.organization_id = ? AND c.client_id IN (${ph})
             AND COALESCE(NULLIF(c.city, ''), 'Unspecified') = ? AND (NOT ${FULLY_SETTLED_EXPR})
           ORDER BY c.principal_outstanding_paise DESC LIMIT 30`
        )
        .all(orgId, ...scopeClients, topUnpaidCity.city) as { agreement_id: string }[]
    ).map((r) => r.agreement_id);

    insights.push({
      id: 'top-unpaid-city',
      category: 'Verified Fact',
      title: `Highest Unsettled POS Concentration: ${topUnpaidCity.city}`,
      summary: `${topUnpaidCity.cnt} unsettled unique cases (excluding Management-confirmed FULLY_SETTLED) carry ₹${(topUnpaidCity.pos / 100).toLocaleString('en-IN', { minimumFractionDigits: 2 })} POS in ${topUnpaidCity.city}.`,
      metricValue: `${topUnpaidCity.cnt} cases`,
      agreementIds: aggs,
    });
  }

  // 2. Largest bucket concentration (Verified Fact)
  const topBucket = db
    .prepare(
      `SELECT COALESCE(NULLIF(c.bucket, ''), 'Unspecified') AS bucket,
              COUNT(*) AS cnt, COALESCE(SUM(c.principal_outstanding_paise), 0) AS pos
       FROM cases c
       WHERE c.organization_id = ? AND c.client_id IN (${ph})
       GROUP BY COALESCE(NULLIF(c.bucket, ''), 'Unspecified')
       ORDER BY cnt DESC LIMIT 1`
    )
    .get(orgId, ...scopeClients) as { bucket: string; cnt: number; pos: number } | undefined;

  if (topBucket && topBucket.cnt > 0) {
    const aggs = (
      db
        .prepare(
          `SELECT agreement_id FROM cases WHERE organization_id = ? AND client_id IN (${ph})
             AND COALESCE(NULLIF(bucket, ''), 'Unspecified') = ?
           ORDER BY principal_outstanding_paise DESC LIMIT 30`
        )
        .all(orgId, ...scopeClients, topBucket.bucket) as { agreement_id: string }[]
    ).map((r) => r.agreement_id);

    insights.push({
      id: 'largest-bucket',
      category: 'Verified Fact',
      title: `Largest Delinquency Bucket: ${topBucket.bucket}`,
      summary: `Bucket ${topBucket.bucket} accounts for ${topBucket.cnt} unique cases with ₹${(topBucket.pos / 100).toLocaleString('en-IN', { minimumFractionDigits: 2 })} POS.`,
      metricValue: `${topBucket.cnt} cases`,
      agreementIds: aggs,
    });
  }

  // 3. Top executive DAC collection (Verified Fact)
  const topDacExec = db
    .prepare(
      `SELECT u.id, u.name, COUNT(*) AS tx_cnt, COALESCE(SUM(pt.amount_paise), 0) AS dac_paise
       FROM payment_transactions pt
       JOIN users u ON u.id = pt.attributed_owner_id
       WHERE pt.organization_id = ? AND pt.client_id IN (${ph})
         AND pt.decision = 'PAID' AND pt.payment_type = 'DAC'
       GROUP BY u.id, u.name
       ORDER BY dac_paise DESC LIMIT 1`
    )
    .get(orgId, ...scopeClients) as { id: number; name: string; tx_cnt: number; dac_paise: number } | undefined;

  if (topDacExec && topDacExec.dac_paise > 0) {
    const aggs = (
      db
        .prepare(
          `SELECT DISTINCT agreement_id FROM payment_transactions
           WHERE organization_id = ? AND client_id IN (${ph}) AND attributed_owner_id = ?
             AND decision = 'PAID' AND payment_type = 'DAC'
           LIMIT 30`
        )
        .all(orgId, ...scopeClients, topDacExec.id) as { agreement_id: string }[]
    ).map((r) => r.agreement_id);

    insights.push({
      id: 'top-dac-exec',
      category: 'Verified Fact',
      title: `Top Attributed DAC Performer: ${topDacExec.name}`,
      summary: `${topDacExec.name} holds ₹${(topDacExec.dac_paise / 100).toLocaleString('en-IN', { minimumFractionDigits: 2 })} confirmed Paid DAC across ${topDacExec.tx_cnt} transaction(s) (ECS & Special excluded).`,
      metricValue: `₹${(topDacExec.dac_paise / 100).toLocaleString('en-IN')}`,
      agreementIds: aggs,
    });
  }

  // 4. Workload Imbalance across active executives (Calculated Indicator)
  const execWorkloads = db
    .prepare(
      `SELECT u.id, u.name,
              COUNT(c.id) AS active_cases,
              COALESCE(SUM(c.principal_outstanding_paise), 0) AS active_pos_paise
       FROM users u
       LEFT JOIN cases c ON c.current_owner_id = u.id
         AND c.organization_id = ? AND c.client_id IN (${ph})
         AND c.case_status IN ('Active', 'Release Requested')
       WHERE u.organization_id = ? AND u.role_code = 'EMPLOYEE' AND u.is_active = 1
       GROUP BY u.id, u.name
       ORDER BY active_pos_paise DESC`
    )
    .all(orgId, ...scopeClients, orgId) as Array<{
    id: number;
    name: string;
    active_cases: number;
    active_pos_paise: number;
  }>;

  if (execWorkloads.length >= 2) {
    const maxExec = execWorkloads[0];
    const minExec = execWorkloads[execWorkloads.length - 1];
    const spreadPaise = maxExec.active_pos_paise - minExec.active_pos_paise;
    if (spreadPaise > 0) {
      const aggs = (
        db
          .prepare(
            `SELECT agreement_id FROM cases
             WHERE organization_id = ? AND client_id IN (${ph}) AND current_owner_id = ?
             ORDER BY principal_outstanding_paise DESC LIMIT 20`
          )
          .all(orgId, ...scopeClients, maxExec.id) as { agreement_id: string }[]
      ).map((r) => r.agreement_id);

      insights.push({
        id: 'workload-imbalance',
        category: 'Calculated Indicator',
        title: `Active POS Workload Spread Between Executives`,
        summary: `${maxExec.name} carries ₹${(maxExec.active_pos_paise / 100).toLocaleString('en-IN')} (${maxExec.active_cases} cases) while ${minExec.name} carries ₹${(minExec.active_pos_paise / 100).toLocaleString('en-IN')} (${minExec.active_cases} cases).`,
        metricValue: `Spread ₹${(spreadPaise / 100).toLocaleString('en-IN')}`,
        agreementIds: aggs,
      });
    }
  }

  // 5. Unassigned & Ready-to-Assign Pool waiting (Suggested Action — requires management execution)
  const unassignedGap = db
    .prepare(
      `SELECT COUNT(*) AS cnt, COALESCE(SUM(principal_outstanding_paise), 0) AS pos
       FROM cases
       WHERE organization_id = ? AND client_id IN (${ph})
         AND current_owner_id IS NULL AND case_status IN ('Unassigned', 'Ready to Assign')`
    )
    .get(orgId, ...scopeClients) as { cnt: number; pos: number };

  if (unassignedGap.cnt > 0) {
    const aggs = (
      db
        .prepare(
          `SELECT agreement_id FROM cases
           WHERE organization_id = ? AND client_id IN (${ph})
             AND current_owner_id IS NULL AND case_status IN ('Unassigned', 'Ready to Assign')
           ORDER BY case_age_days DESC, principal_outstanding_paise DESC LIMIT 30`
        )
        .all(orgId, ...scopeClients) as { agreement_id: string }[]
    ).map((r) => r.agreement_id);

    insights.push({
      id: 'unassigned-gap',
      category: 'Suggested Action',
      title: `Distribute ${unassignedGap.cnt} Unassigned / Ready-to-Assign Cases via POS-Balanced Engine`,
      summary: `₹${(unassignedGap.pos / 100).toLocaleString('en-IN', { minimumFractionDigits: 2 })} POS is currently unassigned. Management review recommended using POS-Balanced or Bucket-Wise Smart Allocation (no automatic assignment is performed).`,
      metricValue: `${unassignedGap.cnt} eligible`,
      agreementIds: aggs,
      actionTarget: 'allocation',
    });
  }

  // 6. Ready-to-Assign cases waiting longest
  const staleReady = db
    .prepare(
      `SELECT c.agreement_id, rh.released_at
       FROM cases c
       LEFT JOIN case_release_history rh ON rh.id = (SELECT MAX(id) FROM case_release_history WHERE case_id = c.id)
       WHERE c.organization_id = ? AND c.client_id IN (${ph}) AND c.case_status = 'Ready to Assign'
       ORDER BY COALESCE(rh.released_at, c.updated_at) ASC LIMIT 20`
    )
    .all(orgId, ...scopeClients) as Array<{ agreement_id: string; released_at: string | null }>;

  if (staleReady.length > 0) {
    const oldestDays = staleReady[0].released_at
      ? Math.max(0, Math.floor((Date.now() - new Date(staleReady[0].released_at).getTime()) / 86_400_000))
      : 0;
    insights.push({
      id: 'ready-pool-ageing',
      category: 'Suggested Action',
      title: `Shuffle ${staleReady.length} Released Cases in Ready-to-Assign Pool`,
      summary: `Oldest released case has waited ${oldestDays} day(s) in the Ready-to-Assign Pool. Open Release & Shuffle to redistribute to eligible executives.`,
      metricValue: `Max ${oldestDays}d`,
      agreementIds: staleReady.map((r) => r.agreement_id),
      actionTarget: 'releases',
    });
  }

  // 7. Incomplete Data / Unresolved Exceptions (explicitly flagged, never hidden!)
  const unattributedPay = db
    .prepare(
      `SELECT agreement_id FROM payment_transactions
       WHERE organization_id = ? AND client_id IN (${ph}) AND attribution_status != 'ATTRIBUTED'
       LIMIT 30`
    )
    .all(orgId, ...scopeClients) as { agreement_id: string }[];

  const pendingDecisionPay = db
    .prepare(
      `SELECT agreement_id FROM payment_transactions
       WHERE organization_id = ? AND client_id IN (${ph}) AND decision = 'PENDING_REVIEW'
       LIMIT 30`
    )
    .all(orgId, ...scopeClients) as { agreement_id: string }[];

  const noContactActive = db
    .prepare(
      `SELECT agreement_id FROM cases
       WHERE organization_id = ? AND client_id IN (${ph})
         AND case_status = 'Active' AND last_contact_at IS NULL
       LIMIT 30`
    )
    .all(orgId, ...scopeClients) as { agreement_id: string }[];

  if (unattributedPay.length > 0 || pendingDecisionPay.length > 0) {
    insights.push({
      id: 'incomplete-payments',
      category: 'Incomplete Data',
      title: `Payment Attribution Exceptions & Pending Management Decisions`,
      summary: `${pendingDecisionPay.length} payment(s) await Management Paid/Unpaid decision and ${unattributedPay.length} payment(s) have unattributed/missing ownership intervals requiring explicit resolution.`,
      metricValue: `${pendingDecisionPay.length + unattributedPay.length} txns`,
      agreementIds: Array.from(
        new Set([...unattributedPay, ...pendingDecisionPay].map((r) => r.agreement_id))
      ),
      actionTarget: 'payments',
    });
  }

  const discrepancyCases = db
    .prepare(
      `SELECT agreement_id FROM cases
       WHERE organization_id = ? AND client_id IN (${ph}) AND settlement_discrepancy_flag = 1
       LIMIT 30`
    )
    .all(orgId, ...scopeClients) as { agreement_id: string }[];

  if (discrepancyCases.length > 0) {
    insights.push({
      id: 'settlement-discrepancies',
      category: 'Incomplete Data',
      title: `Settlement Discrepancy Flags Awaiting Management Review`,
      summary: `${discrepancyCases.length} FULLY_SETTLED case(s) recorded payment reversals or UNPAID overrides and require explicit Management settlement downgrade confirmation.`,
      metricValue: `${discrepancyCases.length} flagged`,
      agreementIds: discrepancyCases.map((r) => r.agreement_id),
      actionTarget: 'payments',
    });
  }

  if (noContactActive.length > 0) {
    insights.push({
      id: 'low-contact-active',
      category: 'Incomplete Data',
      title: `Active Cases Without Recorded Contact Follow-Up`,
      summary: `${noContactActive.length} active case(s) have no logged follow-up timestamp yet; attribution and collection velocity remain incomplete until feedback is logged.`,
      metricValue: `${noContactActive.length} cases`,
      agreementIds: noContactActive.map((r) => r.agreement_id),
      actionTarget: 'cases',
    });
  }

  res.json({ insights, generatedAt: nowUtcIso() });
});

function buildDateWhere(
  col: string,
  startDate: string,
  endDate: string,
  params: (string | number)[]
): string {
  const clauses: string[] = [];
  if (startDate) {
    clauses.push(`${col} >= ?`);
    params.push(`${startDate}T00:00:00.000Z`);
  }
  if (endDate) {
    clauses.push(`${col} <= ?`);
    params.push(`${endDate}T23:59:59.999Z`);
  }
  return clauses.length ? `AND ${clauses.join(' AND ')}` : '';
}

/**
 * Resolves the effective city or bucket for a case at pt.actual_payment_at
 * using case_attributes_history so master updates never rewrite past collection attribution.
 */
function historicalAttrExpr(attr: 'city' | 'bucket'): string {
  const fallbackCol = attr === 'city' ? 'c.city' : 'c.bucket';
  return `COALESCE(NULLIF(COALESCE(
    (SELECT ah.new_value FROM case_attributes_history ah
     WHERE ah.case_id = c.id AND ah.attribute_name = '${attr}' AND ah.effective_from <= pt.actual_payment_at
     ORDER BY ah.effective_from DESC, ah.id DESC LIMIT 1),
    (SELECT ah.old_value FROM case_attributes_history ah
     WHERE ah.case_id = c.id AND ah.attribute_name = '${attr}' AND ah.effective_from > pt.actual_payment_at
     ORDER BY ah.effective_from ASC, ah.id ASC LIMIT 1),
    ${fallbackCol}
  ), ''), 'Unspecified')`;
}

function executeReport(
  reportKey: string,
  orgId: number,
  scopeClients: number[],
  startDate: string,
  endDate: string
) {
  const def = REPORT_CATALOG.find((r) => r.key === reportKey);
  if (!def) return null;

  const ph = scopeClients.map(() => '?').join(',');
  let columns: Array<{ key: string; label: string; type: 'text' | 'number' | 'money' | 'date' }> = [];
  let rows: Array<Record<string, unknown>> = [];

  if (reportKey === 'city_allocation') {
    const p: (string | number)[] = [orgId, ...scopeClients];
    const dSql = buildDateWhere('c.created_at', startDate, endDate, p);
    columns = [
      { key: 'city', label: 'City', type: 'text' },
      { key: 'total_cases', label: 'Total Cases', type: 'number' },
      { key: 'total_pos_paise', label: 'Total POS', type: 'money' },
      { key: 'assigned_cases', label: 'Assigned', type: 'number' },
      { key: 'assigned_pos_paise', label: 'Assigned POS', type: 'money' },
      { key: 'unassigned_cases', label: 'Unassigned', type: 'number' },
      { key: 'unassigned_pos_paise', label: 'Unassigned POS', type: 'money' },
    ];
    rows = db
      .prepare(
        `SELECT COALESCE(NULLIF(c.city, ''), 'Unspecified') AS city,
                COUNT(*) AS total_cases,
                COALESCE(SUM(c.principal_outstanding_paise), 0) AS total_pos_paise,
                SUM(CASE WHEN c.current_owner_id IS NOT NULL THEN 1 ELSE 0 END) AS assigned_cases,
                COALESCE(SUM(CASE WHEN c.current_owner_id IS NOT NULL THEN c.principal_outstanding_paise ELSE 0 END), 0) AS assigned_pos_paise,
                SUM(CASE WHEN c.current_owner_id IS NULL THEN 1 ELSE 0 END) AS unassigned_cases,
                COALESCE(SUM(CASE WHEN c.current_owner_id IS NULL THEN c.principal_outstanding_paise ELSE 0 END), 0) AS unassigned_pos_paise,
                GROUP_CONCAT(c.agreement_id) AS agg_csv
         FROM cases c
         WHERE c.organization_id = ? AND c.client_id IN (${ph}) ${dSql}
         GROUP BY COALESCE(NULLIF(c.city, ''), 'Unspecified')
         ORDER BY total_pos_paise DESC`
      )
      .all(...p) as Array<Record<string, unknown>>;
  } else if (reportKey === 'bucket_allocation') {
    const p: (string | number)[] = [orgId, ...scopeClients];
    const dSql = buildDateWhere('c.created_at', startDate, endDate, p);
    columns = [
      { key: 'bucket', label: 'Bucket', type: 'text' },
      { key: 'total_cases', label: 'Total Cases', type: 'number' },
      { key: 'total_pos_paise', label: 'Total POS', type: 'money' },
      { key: 'assigned_cases', label: 'Assigned', type: 'number' },
      { key: 'unassigned_cases', label: 'Unassigned', type: 'number' },
    ];
    rows = db
      .prepare(
        `SELECT COALESCE(NULLIF(c.bucket, ''), 'Unspecified') AS bucket,
                COUNT(*) AS total_cases,
                COALESCE(SUM(c.principal_outstanding_paise), 0) AS total_pos_paise,
                SUM(CASE WHEN c.current_owner_id IS NOT NULL THEN 1 ELSE 0 END) AS assigned_cases,
                SUM(CASE WHEN c.current_owner_id IS NULL THEN 1 ELSE 0 END) AS unassigned_cases,
                GROUP_CONCAT(c.agreement_id) AS agg_csv
         FROM cases c
         WHERE c.organization_id = ? AND c.client_id IN (${ph}) ${dSql}
         GROUP BY COALESCE(NULLIF(c.bucket, ''), 'Unspecified')
         ORDER BY total_pos_paise DESC`
      )
      .all(...p) as Array<Record<string, unknown>>;
  } else if (reportKey === 'executive_allocation') {
    const p: (string | number)[] = [orgId, ...scopeClients, orgId];
    columns = [
      { key: 'executive_name', label: 'Executive', type: 'text' },
      { key: 'city', label: 'Base City', type: 'text' },
      { key: 'active_cases', label: 'Active Cases', type: 'number' },
      { key: 'active_pos_paise', label: 'Active POS', type: 'money' },
      { key: 'max_active_cases', label: 'Case Capacity', type: 'number' },
    ];
    rows = db
      .prepare(
        `SELECT u.name AS executive_name, COALESCE(u.city, '—') AS city,
                COUNT(c.id) AS active_cases,
                COALESCE(SUM(c.principal_outstanding_paise), 0) AS active_pos_paise,
                COALESCE(cap.max_active_cases, 250) AS max_active_cases,
                GROUP_CONCAT(c.agreement_id) AS agg_csv
         FROM users u
         LEFT JOIN executive_capacity_settings cap ON cap.user_id = u.id
         LEFT JOIN cases c ON c.current_owner_id = u.id AND c.organization_id = ? AND c.client_id IN (${ph})
           AND c.case_status IN ('Active', 'Release Requested')
         WHERE u.organization_id = ? AND u.role_code = 'EMPLOYEE' AND u.is_active = 1
         GROUP BY u.id, u.name, u.city, cap.max_active_cases
         ORDER BY active_pos_paise DESC`
      )
      .all(...p) as Array<Record<string, unknown>>;
  } else if (reportKey === 'city_dac' || reportKey === 'bucket_dac') {
    const groupCol = reportKey === 'city_dac' ? 'city' : 'bucket';
    const histExpr = historicalAttrExpr(groupCol);
    const p: (string | number)[] = [orgId, ...scopeClients];
    const dSql = buildDateWhere('pt.actual_payment_at', startDate, endDate, p);
    columns = [
      { key: groupCol, label: groupCol === 'city' ? 'City' : 'Bucket', type: 'text' },
      { key: 'dac_tx_count', label: 'DAC Tx Count', type: 'number' },
      { key: 'dac_paise', label: 'Confirmed DAC', type: 'money' },
      { key: 'ecs_paise', label: 'ECS (Excluded from DAC)', type: 'money' },
      { key: 'special_paise', label: 'Special (Excluded from DAC)', type: 'money' },
    ];
    rows = db
      .prepare(
        `SELECT ${histExpr} AS ${groupCol},
                SUM(CASE WHEN pt.decision = 'PAID' AND pt.payment_type = 'DAC' THEN 1 ELSE 0 END) AS dac_tx_count,
                COALESCE(SUM(CASE WHEN pt.decision = 'PAID' AND pt.payment_type = 'DAC' THEN pt.amount_paise ELSE 0 END), 0) AS dac_paise,
                COALESCE(SUM(CASE WHEN pt.decision = 'PAID' AND pt.payment_type = 'ECS' THEN pt.amount_paise ELSE 0 END), 0) AS ecs_paise,
                COALESCE(SUM(CASE WHEN pt.decision = 'PAID' AND pt.payment_type = 'SPECIAL' THEN pt.amount_paise ELSE 0 END), 0) AS special_paise,
                GROUP_CONCAT(DISTINCT pt.agreement_id) AS agg_csv
         FROM payment_transactions pt
         JOIN cases c ON c.id = pt.case_id
         WHERE pt.organization_id = ? AND pt.client_id IN (${ph}) AND pt.decision = 'PAID' ${dSql}
         GROUP BY ${histExpr}
         ORDER BY dac_paise DESC`
      )
      .all(...p) as Array<Record<string, unknown>>;
  } else if (reportKey === 'executive_dac') {
    const p: (string | number)[] = [orgId, ...scopeClients];
    const dSql = buildDateWhere('pt.actual_payment_at', startDate, endDate, p);
    columns = [
      { key: 'executive_name', label: 'Attributed Executive', type: 'text' },
      { key: 'dac_tx_count', label: 'Paid DAC Tx', type: 'number' },
      { key: 'dac_paise', label: 'DAC Collection', type: 'money' },
      { key: 'ecs_paise', label: 'ECS Collection', type: 'money' },
      { key: 'special_paise', label: 'Special Collection', type: 'money' },
    ];
    rows = db
      .prepare(
        `SELECT COALESCE(u.name, 'Unattributed Exception') AS executive_name,
                SUM(CASE WHEN pt.decision = 'PAID' AND pt.payment_type = 'DAC' THEN 1 ELSE 0 END) AS dac_tx_count,
                COALESCE(SUM(CASE WHEN pt.decision = 'PAID' AND pt.payment_type = 'DAC' THEN pt.amount_paise ELSE 0 END), 0) AS dac_paise,
                COALESCE(SUM(CASE WHEN pt.decision = 'PAID' AND pt.payment_type = 'ECS' THEN pt.amount_paise ELSE 0 END), 0) AS ecs_paise,
                COALESCE(SUM(CASE WHEN pt.decision = 'PAID' AND pt.payment_type = 'SPECIAL' THEN pt.amount_paise ELSE 0 END), 0) AS special_paise,
                GROUP_CONCAT(DISTINCT pt.agreement_id) AS agg_csv
         FROM payment_transactions pt
         LEFT JOIN users u ON u.id = pt.attributed_owner_id
         WHERE pt.organization_id = ? AND pt.client_id IN (${ph}) AND pt.decision = 'PAID' ${dSql}
         GROUP BY COALESCE(u.name, 'Unattributed Exception')
         ORDER BY dac_paise DESC`
      )
      .all(...p) as Array<Record<string, unknown>>;
  } else if (reportKey === 'employee_city_collection' || reportKey === 'employee_bucket_collection') {
    const dim = reportKey === 'employee_city_collection' ? 'city' : 'bucket';
    const histExpr = historicalAttrExpr(dim);
    const p: (string | number)[] = [orgId, ...scopeClients];
    const dSql = buildDateWhere('pt.actual_payment_at', startDate, endDate, p);
    columns = [
      { key: 'executive_name', label: 'Attributed Executive', type: 'text' },
      { key: dim, label: dim === 'city' ? 'City' : 'Bucket', type: 'text' },
      { key: 'dac_paise', label: 'DAC', type: 'money' },
      { key: 'ecs_paise', label: 'ECS', type: 'money' },
      { key: 'special_paise', label: 'Special', type: 'money' },
    ];
    rows = db
      .prepare(
        `SELECT COALESCE(u.name, 'Unattributed') AS executive_name,
                ${histExpr} AS ${dim},
                COALESCE(SUM(CASE WHEN pt.payment_type = 'DAC' THEN pt.amount_paise ELSE 0 END), 0) AS dac_paise,
                COALESCE(SUM(CASE WHEN pt.payment_type = 'ECS' THEN pt.amount_paise ELSE 0 END), 0) AS ecs_paise,
                COALESCE(SUM(CASE WHEN pt.payment_type = 'SPECIAL' THEN pt.amount_paise ELSE 0 END), 0) AS special_paise,
                GROUP_CONCAT(DISTINCT pt.agreement_id) AS agg_csv
         FROM payment_transactions pt
         JOIN cases c ON c.id = pt.case_id
         LEFT JOIN users u ON u.id = pt.attributed_owner_id
         WHERE pt.organization_id = ? AND pt.client_id IN (${ph}) AND pt.decision = 'PAID' ${dSql}
         GROUP BY COALESCE(u.name, 'Unattributed'), ${histExpr}
         ORDER BY dac_paise DESC`
      )
      .all(...p) as Array<Record<string, unknown>>;
  } else if (reportKey === 'city_bucket_collection') {
    // Separate unique-case POS aggregation + separate historical-attribute payment aggregation CTEs
    const histCityExpr = historicalAttrExpr('city');
    const histBucketExpr = historicalAttrExpr('bucket');
    const p: (string | number)[] = [orgId, ...scopeClients, orgId, ...scopeClients];
    const dSql = buildDateWhere('pt.actual_payment_at', startDate, endDate, p);
    columns = [
      { key: 'city', label: 'City', type: 'text' },
      { key: 'bucket', label: 'Bucket', type: 'text' },
      { key: 'case_count', label: 'Unique Cases', type: 'number' },
      { key: 'pos_paise', label: 'Unique POS', type: 'money' },
      { key: 'dac_paise', label: 'Paid DAC', type: 'money' },
      { key: 'ecs_paise', label: 'Paid ECS', type: 'money' },
      { key: 'special_paise', label: 'Paid Special', type: 'money' },
    ];
    rows = db
      .prepare(
        `WITH case_agg AS (
           SELECT COALESCE(NULLIF(c.city, ''), 'Unspecified') AS city,
                  COALESCE(NULLIF(c.bucket, ''), 'Unspecified') AS bucket,
                  COUNT(*) AS case_count,
                  COALESCE(SUM(c.principal_outstanding_paise), 0) AS pos_paise,
                  GROUP_CONCAT(c.agreement_id) AS agg_csv
           FROM cases c
           WHERE c.organization_id = ? AND c.client_id IN (${ph})
           GROUP BY COALESCE(NULLIF(c.city, ''), 'Unspecified'), COALESCE(NULLIF(c.bucket, ''), 'Unspecified')
         ),
         pay_agg AS (
           SELECT ${histCityExpr} AS city,
                  ${histBucketExpr} AS bucket,
                  COALESCE(SUM(CASE WHEN pt.payment_type = 'DAC' THEN pt.amount_paise ELSE 0 END), 0) AS dac_paise,
                  COALESCE(SUM(CASE WHEN pt.payment_type = 'ECS' THEN pt.amount_paise ELSE 0 END), 0) AS ecs_paise,
                  COALESCE(SUM(CASE WHEN pt.payment_type = 'SPECIAL' THEN pt.amount_paise ELSE 0 END), 0) AS special_paise,
                  GROUP_CONCAT(DISTINCT pt.agreement_id) AS agg_csv
           FROM payment_transactions pt
           JOIN cases c ON c.id = pt.case_id
           WHERE pt.organization_id = ? AND pt.client_id IN (${ph}) AND pt.decision = 'PAID' ${dSql}
           GROUP BY ${histCityExpr}, ${histBucketExpr}
         )
         SELECT ca.city, ca.bucket, ca.case_count, ca.pos_paise,
                COALESCE(pa.dac_paise, 0) AS dac_paise,
                COALESCE(pa.ecs_paise, 0) AS ecs_paise,
                COALESCE(pa.special_paise, 0) AS special_paise,
                ca.agg_csv
         FROM case_agg ca
         LEFT JOIN pay_agg pa ON pa.city = ca.city AND pa.bucket = ca.bucket
         UNION ALL
         SELECT pa.city, pa.bucket, 0 AS case_count, 0 AS pos_paise,
                pa.dac_paise, pa.ecs_paise, pa.special_paise, pa.agg_csv
         FROM pay_agg pa
         WHERE NOT EXISTS (SELECT 1 FROM case_agg ca WHERE ca.city = pa.city AND ca.bucket = pa.bucket)
         ORDER BY pos_paise DESC, dac_paise DESC`
      )
      .all(...p) as Array<Record<string, unknown>>;
  } else if (reportKey === 'ecs_city_bucket' || reportKey === 'special_city_bucket') {
    const pType = reportKey === 'ecs_city_bucket' ? 'ECS' : 'SPECIAL';
    const histCityExpr = historicalAttrExpr('city');
    const histBucketExpr = historicalAttrExpr('bucket');
    const p: (string | number)[] = [orgId, ...scopeClients, pType];
    const dSql = buildDateWhere('pt.actual_payment_at', startDate, endDate, p);
    columns = [
      { key: 'city', label: 'City', type: 'text' },
      { key: 'bucket', label: 'Bucket', type: 'text' },
      { key: 'tx_count', label: `${pType} Tx Count`, type: 'number' },
      { key: 'amount_paise', label: `Paid ${pType} Amount`, type: 'money' },
    ];
    rows = db
      .prepare(
        `SELECT ${histCityExpr} AS city,
                ${histBucketExpr} AS bucket,
                COUNT(*) AS tx_count,
                COALESCE(SUM(pt.amount_paise), 0) AS amount_paise,
                GROUP_CONCAT(DISTINCT pt.agreement_id) AS agg_csv
         FROM payment_transactions pt
         JOIN cases c ON c.id = pt.case_id
         WHERE pt.organization_id = ? AND pt.client_id IN (${ph}) AND pt.decision = 'PAID' AND pt.payment_type = ? ${dSql}
         GROUP BY ${histCityExpr}, ${histBucketExpr}
         ORDER BY amount_paise DESC`
      )
      .all(...p) as Array<Record<string, unknown>>;
  } else if (reportKey === 'unpaid_city_bucket') {
    const p: (string | number)[] = [orgId, ...scopeClients];
    const dSql = buildDateWhere('c.created_at', startDate, endDate, p);
    columns = [
      { key: 'city', label: 'City', type: 'text' },
      { key: 'bucket', label: 'Bucket', type: 'text' },
      { key: 'case_count', label: 'Unsettled Cases', type: 'number' },
      { key: 'unpaid_cases', label: 'UNPAID Cases', type: 'number' },
      { key: 'partially_paid_cases', label: 'PARTIALLY_PAID', type: 'number' },
      { key: 'pending_settlement_cases', label: 'Pending Review', type: 'number' },
      { key: 'pos_paise', label: 'Unique POS Exposure', type: 'money' },
    ];
    rows = db
      .prepare(
        `SELECT COALESCE(NULLIF(c.city, ''), 'Unspecified') AS city,
                COALESCE(NULLIF(c.bucket, ''), 'Unspecified') AS bucket,
                COUNT(*) AS case_count,
                SUM(CASE WHEN ${UNPAID_CASE_EXPR} THEN 1 ELSE 0 END) AS unpaid_cases,
                SUM(CASE WHEN ${PARTIALLY_PAID_EXPR} THEN 1 ELSE 0 END) AS partially_paid_cases,
                SUM(CASE WHEN ${PENDING_SETTLEMENT_EXPR} THEN 1 ELSE 0 END) AS pending_settlement_cases,
                COALESCE(SUM(c.principal_outstanding_paise), 0) AS pos_paise,
                GROUP_CONCAT(c.agreement_id) AS agg_csv
         FROM cases c
         WHERE c.organization_id = ? AND c.client_id IN (${ph}) AND (NOT ${FULLY_SETTLED_EXPR}) ${dSql}
         GROUP BY COALESCE(NULLIF(c.city, ''), 'Unspecified'), COALESCE(NULLIF(c.bucket, ''), 'Unspecified')
         ORDER BY pos_paise DESC`
      )
      .all(...p) as Array<Record<string, unknown>>;
  } else if (reportKey === 'paid_city_bucket') {
    const p: (string | number)[] = [orgId, ...scopeClients];
    const dSql = buildDateWhere('c.created_at', startDate, endDate, p);
    columns = [
      { key: 'city', label: 'City', type: 'text' },
      { key: 'bucket', label: 'Bucket', type: 'text' },
      { key: 'case_count', label: 'Fully Settled Cases', type: 'number' },
      { key: 'pos_paise', label: 'Settled POS', type: 'money' },
    ];
    rows = db
      .prepare(
        `SELECT COALESCE(NULLIF(c.city, ''), 'Unspecified') AS city,
                COALESCE(NULLIF(c.bucket, ''), 'Unspecified') AS bucket,
                COUNT(*) AS case_count,
                COALESCE(SUM(c.principal_outstanding_paise), 0) AS pos_paise,
                GROUP_CONCAT(c.agreement_id) AS agg_csv
         FROM cases c
         WHERE c.organization_id = ? AND c.client_id IN (${ph}) AND ${FULLY_SETTLED_EXPR} ${dSql}
         GROUP BY COALESCE(NULLIF(c.city, ''), 'Unspecified'), COALESCE(NULLIF(c.bucket, ''), 'Unspecified')
         ORDER BY pos_paise DESC`
      )
      .all(...p) as Array<Record<string, unknown>>;
  } else if (reportKey === 'rollback_city_bucket') {
    const p: (string | number)[] = [orgId, ...scopeClients];
    const dSql = buildDateWhere('rc.created_at', startDate, endDate, p);
    columns = [
      { key: 'city', label: 'City', type: 'text' },
      { key: 'bucket', label: 'Bucket', type: 'text' },
      { key: 'rollback_count', label: 'Rollback Cases', type: 'number' },
      { key: 'pos_paise', label: 'Unique Case POS', type: 'money' },
    ];
    rows = db
      .prepare(
        `SELECT COALESCE(NULLIF(c.city, ''), 'Unspecified') AS city,
                COALESCE(NULLIF(c.bucket, ''), 'Unspecified') AS bucket,
                COUNT(DISTINCT c.id) AS rollback_count,
                COALESCE(SUM(c.principal_outstanding_paise), 0) AS pos_paise,
                GROUP_CONCAT(DISTINCT c.agreement_id) AS agg_csv
         FROM rollback_cases rc
         JOIN cases c ON c.id = rc.case_id
         WHERE rc.organization_id = ? AND rc.client_id IN (${ph}) ${dSql}
         GROUP BY COALESCE(NULLIF(c.city, ''), 'Unspecified'), COALESCE(NULLIF(c.bucket, ''), 'Unspecified')
         ORDER BY pos_paise DESC`
      )
      .all(...p) as Array<Record<string, unknown>>;
  } else if (reportKey === 'released_by_executive') {
    const p: (string | number)[] = [orgId, ...scopeClients];
    const dSql = buildDateWhere('rh.released_at', startDate, endDate, p);
    columns = [
      { key: 'previous_executive', label: 'Previous Executive', type: 'text' },
      { key: 'release_reason', label: 'Release Reason', type: 'text' },
      { key: 'release_events', label: 'Release Events', type: 'number' },
      { key: 'released_cases', label: 'Unique Cases', type: 'number' },
      { key: 'pos_paise', label: 'Unique Released POS', type: 'money' },
    ];
    rows = db
      .prepare(
        `WITH ev AS (
           SELECT rh.previous_owner_id, rh.release_reason,
                  COUNT(*) AS release_events
           FROM case_release_history rh
           WHERE rh.organization_id = ? AND rh.client_id IN (${ph}) ${dSql}
           GROUP BY rh.previous_owner_id, rh.release_reason
         ),
         uniq AS (
           SELECT DISTINCT rh.previous_owner_id, rh.release_reason, rh.case_id
           FROM case_release_history rh
           WHERE rh.organization_id = ? AND rh.client_id IN (${ph}) ${dSql}
         )
         SELECT u.name AS previous_executive, uniq.release_reason,
                ev.release_events,
                COUNT(uniq.case_id) AS released_cases,
                COALESCE(SUM(c.principal_outstanding_paise), 0) AS pos_paise,
                GROUP_CONCAT(c.agreement_id) AS agg_csv
         FROM uniq
         JOIN cases c ON c.id = uniq.case_id
         JOIN users u ON u.id = uniq.previous_owner_id
         JOIN ev ON ev.previous_owner_id = uniq.previous_owner_id AND ev.release_reason = uniq.release_reason
         GROUP BY u.name, uniq.release_reason, ev.release_events
         ORDER BY released_cases DESC`
      )
      .all(...p, ...p) as Array<Record<string, unknown>>;
  } else if (reportKey === 'ready_to_assign_ageing') {
    const p: (string | number)[] = [orgId, ...scopeClients];
    const dSql = buildDateWhere('COALESCE(rh.released_at, c.updated_at)', startDate, endDate, p);
    columns = [
      { key: 'agreement_id', label: 'Agreement ID', type: 'text' },
      { key: 'customer_name', label: 'Customer', type: 'text' },
      { key: 'city', label: 'City', type: 'text' },
      { key: 'bucket', label: 'Bucket', type: 'text' },
      { key: 'pos_paise', label: 'POS', type: 'money' },
      { key: 'previous_executive', label: 'Previous Executive', type: 'text' },
      { key: 'release_approved_at', label: 'Released At (IST)', type: 'date' },
      { key: 'days_in_pool', label: 'Days in Pool', type: 'number' },
    ];
    const raw = db
      .prepare(
        `SELECT c.agreement_id, c.customer_name, COALESCE(c.city, '—') AS city,
                COALESCE(c.bucket, '—') AS bucket, c.principal_outstanding_paise AS pos_paise,
                COALESCE(prev_u.name, '—') AS previous_executive,
                COALESCE(rh.released_at, c.updated_at) AS release_approved_at
         FROM cases c
         LEFT JOIN case_release_history rh ON rh.id = (SELECT MAX(id) FROM case_release_history WHERE case_id = c.id)
         LEFT JOIN users prev_u ON prev_u.id = rh.previous_owner_id
         WHERE c.organization_id = ? AND c.client_id IN (${ph}) AND c.case_status = 'Ready to Assign' ${dSql}
         ORDER BY COALESCE(rh.released_at, c.updated_at) ASC`
      )
      .all(...p) as Array<Record<string, unknown>>;
    rows = raw.map((r) => ({
      ...r,
      days_in_pool: Math.max(
        0,
        Math.floor((Date.now() - new Date(String(r.release_approved_at)).getTime()) / 86_400_000)
      ),
      agg_csv: String(r.agreement_id),
    }));
  } else if (reportKey === 'ownership_duration') {
    const p: (string | number)[] = [orgId, ...scopeClients];
    const dSql = buildDateWhere('oh.assigned_at', startDate, endDate, p);
    columns = [
      { key: 'agreement_id', label: 'Agreement ID', type: 'text' },
      { key: 'executive_name', label: 'Owner', type: 'text' },
      { key: 'assignment_type', label: 'Type', type: 'text' },
      { key: 'assigned_at', label: 'Assigned At (IST)', type: 'date' },
      { key: 'released_at', label: 'Released At (IST)', type: 'date' },
      { key: 'duration_days', label: 'Duration (Days)', type: 'number' },
    ];
    const raw = db
      .prepare(
        `SELECT c.agreement_id, u.name AS executive_name, oh.assignment_type,
                oh.assigned_at, oh.released_at
         FROM case_ownership_history oh
         JOIN cases c ON c.id = oh.case_id
         JOIN users u ON u.id = oh.owner_id
         WHERE oh.organization_id = ? AND oh.client_id IN (${ph}) ${dSql}
         ORDER BY oh.assigned_at DESC LIMIT 300`
      )
      .all(...p) as Array<Record<string, unknown>>;
    rows = raw.map((r) => {
      const endMs = r.released_at ? new Date(String(r.released_at)).getTime() : Date.now();
      const startMs = new Date(String(r.assigned_at)).getTime();
      return {
        ...r,
        released_at: r.released_at || 'OPEN',
        duration_days: Math.max(0, Math.round(((endMs - startMs) / 86_400_000) * 10) / 10),
        agg_csv: String(r.agreement_id),
      };
    });
  } else if (reportKey === 'transfer_history') {
    const p: (string | number)[] = [orgId, ...scopeClients];
    const dSql = buildDateWhere('tr.requested_at', startDate, endDate, p);
    columns = [
      { key: 'batch_ref', label: 'Batch Ref', type: 'text' },
      { key: 'requesting_employee', label: 'From Executive', type: 'text' },
      { key: 'receiving_employee', label: 'To Executive', type: 'text' },
      { key: 'case_count', label: 'Cases', type: 'number' },
      { key: 'status', label: 'Status', type: 'text' },
      { key: 'requested_at', label: 'Requested At (IST)', type: 'date' },
      { key: 'final_ownership_at', label: 'Finalized (IST)', type: 'date' },
    ];
    rows = db
      .prepare(
        `SELECT tr.batch_ref, req_u.name AS requesting_employee, rec_u.name AS receiving_employee,
                COUNT(tri.case_id) AS case_count, tr.status, tr.requested_at,
                COALESCE(tr.final_ownership_at, '—') AS final_ownership_at,
                GROUP_CONCAT(c.agreement_id) AS agg_csv
         FROM case_transfer_requests tr
         JOIN users req_u ON req_u.id = tr.requesting_employee_id
         JOIN users rec_u ON rec_u.id = tr.receiving_employee_id
         LEFT JOIN case_transfer_request_items tri ON tri.transfer_request_id = tr.id
         LEFT JOIN cases c ON c.id = tri.case_id
         WHERE tr.organization_id = ? AND tr.client_id IN (${ph}) ${dSql}
         GROUP BY tr.id
         ORDER BY tr.id DESC LIMIT 200`
      )
      .all(...p) as Array<Record<string, unknown>>;
  } else if (reportKey === 'payment_attribution_history') {
    const p: (string | number)[] = [orgId, ...scopeClients];
    const dSql = buildDateWhere('pt.actual_payment_at', startDate, endDate, p);
    columns = [
      { key: 'source_reference', label: 'Source Ref', type: 'text' },
      { key: 'agreement_id', label: 'Agreement ID', type: 'text' },
      { key: 'payment_type', label: 'Type', type: 'text' },
      { key: 'amount_paise', label: 'Amount', type: 'money' },
      { key: 'decision', label: 'Decision', type: 'text' },
      { key: 'attributed_owner', label: 'Attributed Owner', type: 'text' },
      { key: 'attribution_status', label: 'Attribution Status', type: 'text' },
      { key: 'actual_payment_at', label: 'Payment At (IST)', type: 'date' },
    ];
    rows = db
      .prepare(
        `SELECT pt.source_reference, pt.agreement_id, pt.payment_type, pt.amount_paise,
                pt.decision, COALESCE(u.name, 'Unattributed') AS attributed_owner,
                pt.attribution_status, pt.actual_payment_at, pt.agreement_id AS agg_csv
         FROM payment_transactions pt
         LEFT JOIN users u ON u.id = pt.attributed_owner_id
         WHERE pt.organization_id = ? AND pt.client_id IN (${ph}) ${dSql}
         ORDER BY pt.actual_payment_at DESC LIMIT 300`
      )
      .all(...p) as Array<Record<string, unknown>>;
  } else if (reportKey === 'allocation_performance') {
    const p: (string | number)[] = [orgId, ...scopeClients];
    const dSql = buildDateWhere('ab.created_at', startDate, endDate, p);
    columns = [
      { key: 'batch_id', label: 'Batch #', type: 'number' },
      { key: 'client_name', label: 'Client', type: 'text' },
      { key: 'method', label: 'Algorithm', type: 'text' },
      { key: 'import_method', label: 'Source', type: 'text' },
      { key: 'total_cases', label: 'Cases', type: 'number' },
      { key: 'total_pos_paise', label: 'Allocated POS', type: 'money' },
      { key: 'operator_name', label: 'Operator', type: 'text' },
      { key: 'created_at', label: 'Committed (IST)', type: 'date' },
    ];
    rows = db
      .prepare(
        `SELECT ab.id AS batch_id, cl.name AS client_name, ab.method, ab.import_method,
                ab.total_cases, ab.total_pos_paise, u.name AS operator_name, ab.created_at,
                (SELECT GROUP_CONCAT(abi.agreement_id) FROM allocation_batch_items abi WHERE abi.batch_id = ab.id) AS agg_csv
         FROM allocation_batches ab
         JOIN clients cl ON cl.id = ab.client_id
         JOIN users u ON u.id = ab.operator_id
         WHERE ab.organization_id = ? AND ab.client_id IN (${ph}) ${dSql}
         ORDER BY ab.id DESC LIMIT 100`
      )
      .all(...p) as Array<Record<string, unknown>>;
  } else if (reportKey === 'executive_workload_comparison') {
    const payParams: (string | number)[] = [orgId, ...scopeClients];
    const payDateSql = buildDateWhere('pt.actual_payment_at', startDate, endDate, payParams);
    columns = [
      { key: 'executive_name', label: 'Executive', type: 'text' },
      { key: 'active_cases', label: 'Active Cases', type: 'number' },
      { key: 'active_pos_paise', label: 'Active POS', type: 'money' },
      { key: 'max_active_cases', label: 'Max Cases', type: 'number' },
      { key: 'dac_paise', label: 'Attributed DAC', type: 'money' },
      { key: 'ecs_paise', label: 'Attributed ECS', type: 'money' },
      { key: 'special_paise', label: 'Attributed Special', type: 'money' },
    ];
    rows = db
      .prepare(
        `WITH case_load AS (
           SELECT c.current_owner_id AS uid, COUNT(*) AS active_cases,
                  COALESCE(SUM(c.principal_outstanding_paise), 0) AS active_pos_paise,
                  GROUP_CONCAT(c.agreement_id) AS agg_csv
           FROM cases c
           WHERE c.organization_id = ? AND c.client_id IN (${ph})
             AND c.case_status IN ('Active', 'Release Requested') AND c.current_owner_id IS NOT NULL
           GROUP BY c.current_owner_id
         ),
         pay_load AS (
           SELECT pt.attributed_owner_id AS uid,
                  COALESCE(SUM(CASE WHEN pt.payment_type = 'DAC' THEN pt.amount_paise ELSE 0 END), 0) AS dac_paise,
                  COALESCE(SUM(CASE WHEN pt.payment_type = 'ECS' THEN pt.amount_paise ELSE 0 END), 0) AS ecs_paise,
                  COALESCE(SUM(CASE WHEN pt.payment_type = 'SPECIAL' THEN pt.amount_paise ELSE 0 END), 0) AS special_paise
           FROM payment_transactions pt
           WHERE pt.organization_id = ? AND pt.client_id IN (${ph}) AND pt.decision = 'PAID' ${payDateSql}
           GROUP BY pt.attributed_owner_id
         )
         SELECT u.name AS executive_name,
                COALESCE(cl.active_cases, 0) AS active_cases,
                COALESCE(cl.active_pos_paise, 0) AS active_pos_paise,
                COALESCE(cap.max_active_cases, 250) AS max_active_cases,
                COALESCE(pl.dac_paise, 0) AS dac_paise,
                COALESCE(pl.ecs_paise, 0) AS ecs_paise,
                COALESCE(pl.special_paise, 0) AS special_paise,
                cl.agg_csv
         FROM users u
         LEFT JOIN executive_capacity_settings cap ON cap.user_id = u.id
         LEFT JOIN case_load cl ON cl.uid = u.id
         LEFT JOIN pay_load pl ON pl.uid = u.id
         WHERE u.organization_id = ? AND u.role_code = 'EMPLOYEE' AND u.is_active = 1
         ORDER BY active_pos_paise DESC`
      )
      .all(orgId, ...scopeClients, ...payParams, orgId) as Array<Record<string, unknown>>;
  } else if (reportKey === 'allocation_gap_analysis') {
    const p: (string | number)[] = [orgId, ...scopeClients];
    const dSql = buildDateWhere('c.created_at', startDate, endDate, p);
    columns = [
      { key: 'city', label: 'City', type: 'text' },
      { key: 'bucket', label: 'Bucket', type: 'text' },
      { key: 'total_cases', label: 'Total Cases', type: 'number' },
      { key: 'unassigned_cases', label: 'Unassigned Cases', type: 'number' },
      { key: 'ready_cases', label: 'Ready to Assign', type: 'number' },
      { key: 'gap_pos_paise', label: 'Unallocated POS Gap', type: 'money' },
    ];
    rows = db
      .prepare(
        `SELECT COALESCE(NULLIF(c.city, ''), 'Unspecified') AS city,
                COALESCE(NULLIF(c.bucket, ''), 'Unspecified') AS bucket,
                COUNT(*) AS total_cases,
                SUM(CASE WHEN c.current_owner_id IS NULL THEN 1 ELSE 0 END) AS unassigned_cases,
                SUM(CASE WHEN c.case_status = 'Ready to Assign' THEN 1 ELSE 0 END) AS ready_cases,
                COALESCE(SUM(CASE WHEN c.current_owner_id IS NULL AND c.case_status IN ('Unassigned', 'Ready to Assign') THEN c.principal_outstanding_paise ELSE 0 END), 0) AS gap_pos_paise,
                GROUP_CONCAT(CASE WHEN c.current_owner_id IS NULL THEN c.agreement_id END) AS agg_csv
         FROM cases c
         WHERE c.organization_id = ? AND c.client_id IN (${ph}) ${dSql}
         GROUP BY COALESCE(NULLIF(c.city, ''), 'Unspecified'), COALESCE(NULLIF(c.bucket, ''), 'Unspecified')
         HAVING gap_pos_paise > 0 OR unassigned_cases > 0
         ORDER BY gap_pos_paise DESC`
      )
      .all(...p) as Array<Record<string, unknown>>;
  }

  const normalizedRows = rows.map((r) => {
    const aggStr = r.agg_csv ? String(r.agg_csv) : '';
    const agreementIds = aggStr
      ? Array.from(new Set(aggStr.split(',').filter(Boolean))).slice(0, 500)
      : [];
    const copy = { ...r };
    delete copy.agg_csv;
    return { ...copy, agreementIds };
  });

  return { report: def, columns, rows: normalizedRows };
}

reportsRouter.get('/:reportKey/export.csv', requireRole('MANAGEMENT'), (req: AuthedRequest, res) => {
  const { error, scopeClients } = resolveClientScope(req);
  if (error) {
    res.status(403).json({ error });
    return;
  }
  const reportKey = String(req.params.reportKey);
  const startDate = String(req.query.startDate || '').trim();
  const endDate = String(req.query.endDate || '').trim();

  const result =
    scopeClients.length > 0
      ? executeReport(reportKey, req.user!.organization_id, scopeClients, startDate, endDate)
      : null;

  if (!result) {
    res.status(404).json({ error: 'Report not found or empty scope.' });
    return;
  }

  const header = result.columns.map((c) => sanitizeCsvCell(c.label)).join(',');
  const lines = result.rows.map((r) =>
    result.columns
      .map((c) => {
        const val = (r as Record<string, unknown>)[c.key];
        if (c.type === 'money') return sanitizeCsvCell((Number(val || 0) / 100).toFixed(2));
        return sanitizeCsvCell(val);
      })
      .join(',')
  );

  db.prepare(
    `INSERT INTO export_logs (organization_id, client_id, user_id, export_type, filters_json, row_count, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  ).run(
    req.user!.organization_id,
    req.query.clientId ? Number(req.query.clientId) : null,
    req.user!.id,
    `REPORT_${reportKey.toUpperCase()}`,
    JSON.stringify(req.query),
    result.rows.length,
    nowUtcIso()
  );

  auditFromReq(req, {
    action: 'COLLECTION_REPORT_EXPORTED',
    entityType: 'report',
    entityId: reportKey,
    after: { rowCount: result.rows.length },
  });

  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="mahavtaar_${reportKey}.csv"`);
  res.send([header, ...lines].join('\n'));
});

reportsRouter.get('/:reportKey', requireRole('MANAGEMENT'), (req: AuthedRequest, res) => {
  const { error, scopeClients } = resolveClientScope(req);
  if (error) {
    res.status(403).json({ error });
    return;
  }
  const reportKey = String(req.params.reportKey);
  const startDate = String(req.query.startDate || '').trim();
  const endDate = String(req.query.endDate || '').trim();

  if (scopeClients.length === 0) {
    const def = REPORT_CATALOG.find((r) => r.key === reportKey);
    if (!def) {
      res.status(404).json({ error: 'Unknown report key.' });
      return;
    }
    res.json({ report: def, columns: [], rows: [] });
    return;
  }

  const result = executeReport(reportKey, req.user!.organization_id, scopeClients, startDate, endDate);
  if (!result) {
    res.status(404).json({ error: 'Unknown report key.' });
    return;
  }
  res.json(result);
});
