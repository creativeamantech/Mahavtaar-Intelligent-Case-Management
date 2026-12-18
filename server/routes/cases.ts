import { Router } from 'express';
import { db, nowUtcIso } from '../db.ts';
import { getAuthorizedClientIds, requireAuth, userCanAccessClient } from '../security.ts';
import type { AuthedRequest } from '../security.ts';
import { auditFromReq } from '../audit.ts';

export const casesRouter = Router();
casesRouter.use(requireAuth);

function buildCaseWhere(req: AuthedRequest) {
  const user = req.user!;
  const authorizedClientIds = getAuthorizedClientIds(user);
  const where: string[] = ['c.organization_id = ?'];
  const params: (string | number)[] = [user.organization_id];

  if (authorizedClientIds.length === 0) {
    where.push('1 = 0');
    return { whereSql: where.join(' AND '), params, forbidden: false };
  }

  const clientIdParam = req.query.clientId ? Number(req.query.clientId) : null;
  if (clientIdParam) {
    if (!userCanAccessClient(user, clientIdParam)) {
      where.push('1 = 0');
      return { whereSql: where.join(' AND '), params, forbidden: true };
    }
    where.push('c.client_id = ?');
    params.push(clientIdParam);
  } else {
    where.push(`c.client_id IN (${authorizedClientIds.map(() => '?').join(',')})`);
    params.push(...authorizedClientIds);
  }

  if (user.role_code === 'EMPLOYEE') {
    where.push("c.current_owner_id = ? AND c.case_status IN ('Active', 'Release Requested')");
    params.push(user.id);
  }

  const assignedState = String(req.query.assignedState || '').toUpperCase();
  if (assignedState === 'ASSIGNED') {
    where.push('c.current_owner_id IS NOT NULL');
  } else if (assignedState === 'UNASSIGNED') {
    where.push("c.current_owner_id IS NULL AND c.case_status IN ('Unassigned', 'Ready to Assign')");
  } else if (assignedState === 'READY_TO_ASSIGN') {
    where.push("c.case_status = 'Ready to Assign'");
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

  const caseStatus = String(req.query.caseStatus || '').trim();
  if (caseStatus) {
    where.push('c.case_status = ?');
    params.push(caseStatus);
  }

  const paidState = String(req.query.paidState || '').toUpperCase();
  if (paidState === 'PAID') {
    where.push(
      "(c.case_status = 'Already Paid' OR c.settlement_status IN ('Settled', 'Partial Payment', 'Pending Settlement Review') OR EXISTS (SELECT 1 FROM payment_transactions pt WHERE pt.case_id = c.id AND pt.decision = 'PAID'))"
    );
  } else if (paidState === 'UNPAID') {
    where.push(
      "(c.case_status != 'Already Paid' AND c.settlement_status NOT IN ('Settled', 'Partial Payment', 'Pending Settlement Review') AND NOT EXISTS (SELECT 1 FROM payment_transactions pt WHERE pt.case_id = c.id AND pt.decision = 'PAID'))"
    );
  } else if (paidState === 'PENDING_REVIEW') {
    where.push(
      "EXISTS (SELECT 1 FROM payment_transactions pt WHERE pt.case_id = c.id AND pt.decision = 'PENDING_REVIEW')"
    );
  } else if (paidState === 'PENDING_SETTLEMENT') {
    where.push("c.settlement_status = 'Pending Settlement Review'");
  } else if (paidState === 'ROLLBACK') {
    where.push("c.case_status IN ('Rollback Assigned', 'Rollback Closed')");
  }

  const ownerId = req.query.ownerId ? Number(req.query.ownerId) : null;
  if (ownerId && user.role_code === 'MANAGEMENT' && assignedState !== 'UNASSIGNED') {
    where.push('c.current_owner_id = ?');
    params.push(ownerId);
  }

  const minPos = req.query.minPos ? Number(req.query.minPos) * 100 : null;
  const maxPos = req.query.maxPos ? Number(req.query.maxPos) * 100 : null;
  if (minPos !== null && Number.isFinite(minPos)) {
    where.push('c.principal_outstanding_paise >= ?');
    params.push(Math.round(minPos));
  }
  if (maxPos !== null && Number.isFinite(maxPos)) {
    where.push('c.principal_outstanding_paise <= ?');
    params.push(Math.round(maxPos));
  }

  const search = String(req.query.search || '').trim();
  if (search) {
    const q = `%${search}%`;
    where.push(
      '(c.agreement_id LIKE ? OR c.customer_name LIKE ? OR c.mobile_number LIKE ? OR COALESCE(u.name, \'\') LIKE ? OR cl.name LIKE ?)'
    );
    params.push(q, q, q, q, q);
  }

  return { whereSql: where.join(' AND '), params, forbidden: false };
}

casesRouter.get('/summary', (req: AuthedRequest, res) => {
  const user = req.user!;
  const authorizedClientIds = getAuthorizedClientIds(user);
  if (authorizedClientIds.length === 0) {
    res.json({
      totalCases: 0,
      totalPosPaise: 0,
      assignedCases: 0,
      assignedPosPaise: 0,
      unassignedCases: 0,
      unassignedPosPaise: 0,
      readyToAssignCases: 0,
      readyToAssignPosPaise: 0,
      activeClients: 0,
      activeExecutives: 0,
      recentBatches: [],
      bucketBreakdown: [],
      cityBreakdown: [],
    });
    return;
  }

  const clientIdParam = req.query.clientId ? Number(req.query.clientId) : null;
  if (clientIdParam && !userCanAccessClient(user, clientIdParam)) {
    res.status(403).json({ error: 'Forbidden: unauthorized client scope.' });
    return;
  }

  const scopeClients = clientIdParam ? [clientIdParam] : authorizedClientIds;
  const placeholders = scopeClients.map(() => '?').join(',');
  const ownerClause = user.role_code === 'EMPLOYEE' ? 'AND current_owner_id = ?' : '';
  const baseParams: (string | number)[] = [user.organization_id, ...scopeClients];
  if (user.role_code === 'EMPLOYEE') baseParams.push(user.id);

  const metrics = db
    .prepare(
      `SELECT
         COUNT(*) AS total_cases,
         COALESCE(SUM(principal_outstanding_paise), 0) AS total_pos_paise,
         SUM(CASE WHEN current_owner_id IS NOT NULL THEN 1 ELSE 0 END) AS assigned_cases,
         COALESCE(SUM(CASE WHEN current_owner_id IS NOT NULL THEN principal_outstanding_paise ELSE 0 END), 0) AS assigned_pos_paise,
         SUM(CASE WHEN current_owner_id IS NULL AND case_status IN ('Unassigned', 'Ready to Assign') THEN 1 ELSE 0 END) AS unassigned_cases,
         COALESCE(SUM(CASE WHEN current_owner_id IS NULL AND case_status IN ('Unassigned', 'Ready to Assign') THEN principal_outstanding_paise ELSE 0 END), 0) AS unassigned_pos_paise,
         SUM(CASE WHEN case_status = 'Ready to Assign' THEN 1 ELSE 0 END) AS ready_cases,
         COALESCE(SUM(CASE WHEN case_status = 'Ready to Assign' THEN principal_outstanding_paise ELSE 0 END), 0) AS ready_pos_paise
       FROM cases
       WHERE organization_id = ? AND client_id IN (${placeholders}) ${ownerClause}`
    )
    .get(...baseParams) as Record<string, number>;

  const bucketBreakdown = db
    .prepare(
      `SELECT COALESCE(bucket, 'Unspecified') AS bucket,
              COUNT(*) AS case_count,
              COALESCE(SUM(principal_outstanding_paise), 0) AS pos_paise,
              SUM(CASE WHEN current_owner_id IS NOT NULL THEN 1 ELSE 0 END) AS assigned_count,
              SUM(CASE WHEN current_owner_id IS NULL THEN 1 ELSE 0 END) AS unassigned_count
       FROM cases
       WHERE organization_id = ? AND client_id IN (${placeholders}) ${ownerClause}
       GROUP BY COALESCE(bucket, 'Unspecified')
       ORDER BY pos_paise DESC`
    )
    .all(...baseParams);

  const cityBreakdown = db
    .prepare(
      `SELECT COALESCE(city, 'Unspecified') AS city,
              COUNT(*) AS case_count,
              COALESCE(SUM(principal_outstanding_paise), 0) AS pos_paise,
              SUM(CASE WHEN current_owner_id IS NOT NULL THEN 1 ELSE 0 END) AS assigned_count,
              SUM(CASE WHEN current_owner_id IS NULL THEN 1 ELSE 0 END) AS unassigned_count
       FROM cases
       WHERE organization_id = ? AND client_id IN (${placeholders}) ${ownerClause}
       GROUP BY COALESCE(city, 'Unspecified')
       ORDER BY pos_paise DESC
       LIMIT 12`
    )
    .all(...baseParams);

  const activeExecs =
    user.role_code === 'MANAGEMENT'
      ? (
          db
            .prepare(
              `SELECT COUNT(*) AS cnt FROM users WHERE organization_id = ? AND role_code = 'EMPLOYEE' AND is_active = 1`
            )
            .get(user.organization_id) as { cnt: number }
        ).cnt
      : 1;

  const recentBatches =
    user.role_code === 'MANAGEMENT'
      ? db
          .prepare(
            `SELECT ab.id, ab.method, ab.import_method, ab.total_cases, ab.total_pos_paise, ab.status, ab.created_at,
                    u.name AS operator_name, cl.name AS client_name
             FROM allocation_batches ab
             JOIN users u ON u.id = ab.operator_id
             JOIN clients cl ON cl.id = ab.client_id
             WHERE ab.organization_id = ? AND ab.client_id IN (${placeholders})
             ORDER BY ab.id DESC LIMIT 6`
          )
          .all(user.organization_id, ...scopeClients)
      : [];

  res.json({
    totalCases: metrics.total_cases || 0,
    totalPosPaise: metrics.total_pos_paise || 0,
    assignedCases: metrics.assigned_cases || 0,
    assignedPosPaise: metrics.assigned_pos_paise || 0,
    unassignedCases: metrics.unassigned_cases || 0,
    unassignedPosPaise: metrics.unassigned_pos_paise || 0,
    readyToAssignCases: metrics.ready_cases || 0,
    readyToAssignPosPaise: metrics.ready_pos_paise || 0,
    activeClients: scopeClients.length,
    activeExecutives: activeExecs,
    bucketBreakdown,
    cityBreakdown,
    recentBatches,
  });
});

casesRouter.get('/', (req: AuthedRequest, res) => {
  const { whereSql, params, forbidden } = buildCaseWhere(req);
  if (forbidden) {
    res.status(403).json({ error: 'Forbidden: unauthorized client scope.' });
    return;
  }
  const page = Math.max(1, Number(req.query.page || 1));
  const pageSize = Math.min(100, Math.max(10, Number(req.query.pageSize || 25)));

  const sortColMap: Record<string, string> = {
    agreement_id: 'c.agreement_id',
    customer_name: 'c.customer_name',
    city: 'c.city',
    bucket: 'c.bucket',
    emi_amount_paise: 'c.emi_amount_paise',
    principal_outstanding_paise: 'c.principal_outstanding_paise',
    case_age_days: 'c.case_age_days',
    case_status: 'c.case_status',
    updated_at: 'c.updated_at',
  };
  const sortKey = sortColMap[String(req.query.sortBy || '')] || 'c.updated_at';
  const sortDir = String(req.query.sortDir || 'desc').toUpperCase() === 'ASC' ? 'ASC' : 'DESC';

  const countRow = db
    .prepare(
      `SELECT COUNT(*) AS cnt, COALESCE(SUM(c.principal_outstanding_paise), 0) AS total_pos_paise
       FROM cases c
       JOIN clients cl ON cl.id = c.client_id
       LEFT JOIN users u ON u.id = c.current_owner_id
       WHERE ${whereSql}`
    )
    .get(...params) as { cnt: number; total_pos_paise: number };

  const rows = db
    .prepare(
      `SELECT c.id, c.organization_id, c.client_id, cl.name AS client_name, cl.code AS client_code,
              c.agreement_id, c.customer_name, c.mobile_number, c.city, c.bucket,
              c.emi_amount_paise, c.principal_outstanding_paise, c.approximate_foreclosure_amount_paise,
              c.current_owner_id, u.name AS owner_name, u.email AS owner_email,
              c.case_status, c.settlement_status, c.is_locked, c.case_age_days,
              c.version, c.last_feedback, c.last_contact_at, c.created_at, c.updated_at,
              (SELECT oh.assigned_at FROM case_ownership_history oh
               WHERE oh.case_id = c.id AND oh.released_at IS NULL
               ORDER BY oh.id DESC LIMIT 1) AS assigned_at
       FROM cases c
       JOIN clients cl ON cl.id = c.client_id
       LEFT JOIN users u ON u.id = c.current_owner_id
       WHERE ${whereSql}
       ORDER BY ${sortKey} ${sortDir}, c.id DESC
       LIMIT ? OFFSET ?`
    )
    .all(...params, pageSize, (page - 1) * pageSize);

  const user = req.user!;
  const authorizedIds = getAuthorizedClientIds(user);
  let buckets: string[] = [];
  let cities: string[] = [];
  if (authorizedIds.length > 0) {
    const scopeId = req.query.clientId ? [Number(req.query.clientId)] : authorizedIds;
    const ph = scopeId.map(() => '?').join(',');
    const ownerFilter = user.role_code === 'EMPLOYEE' ? 'AND current_owner_id = ?' : '';
    const fParams: (string | number)[] = [user.organization_id, ...scopeId];
    if (user.role_code === 'EMPLOYEE') fParams.push(user.id);

    buckets = (
      db
        .prepare(
          `SELECT DISTINCT bucket FROM cases WHERE organization_id = ? AND client_id IN (${ph}) ${ownerFilter} AND bucket IS NOT NULL AND bucket != '' ORDER BY bucket ASC`
        )
        .all(...fParams) as { bucket: string }[]
    ).map((r) => r.bucket);

    cities = (
      db
        .prepare(
          `SELECT DISTINCT city FROM cases WHERE organization_id = ? AND client_id IN (${ph}) ${ownerFilter} AND city IS NOT NULL AND city != '' ORDER BY city ASC`
        )
        .all(...fParams) as { city: string }[]
    ).map((r) => r.city);
  }

  res.json({
    rows,
    total: countRow.cnt,
    totalPosPaise: countRow.total_pos_paise,
    page,
    pageSize,
    facets: { buckets, cities },
  });
});

casesRouter.get('/export.csv', (req: AuthedRequest, res) => {
  const { whereSql, params, forbidden } = buildCaseWhere(req);
  if (forbidden) {
    res.status(403).json({ error: 'Forbidden: unauthorized client scope.' });
    return;
  }
  const rows = db
    .prepare(
      `SELECT cl.name AS client_name, c.agreement_id, c.customer_name, c.mobile_number, c.city, c.bucket,
              c.emi_amount_paise, c.principal_outstanding_paise, c.approximate_foreclosure_amount_paise,
              COALESCE(u.name, 'Unassigned') AS owner_name, c.case_status, c.settlement_status, c.case_age_days, c.last_feedback
       FROM cases c
       JOIN clients cl ON cl.id = c.client_id
       LEFT JOIN users u ON u.id = c.current_owner_id
       WHERE ${whereSql}
       ORDER BY c.id DESC
       LIMIT 10000`
    )
    .all(...params) as Array<Record<string, unknown>>;

  const escapeCsv = (val: unknown) => {
    const s = String(val ?? '');
    if (s.includes(',') || s.includes('"') || s.includes('\n')) {
      return `"${s.replace(/"/g, '""')}"`;
    }
    return s;
  };

  const header = [
    'Client',
    'Agreement ID',
    'Customer Name',
    'Mobile Number',
    'City',
    'Bucket',
    'EMI (INR)',
    'POS (INR)',
    'Foreclosure (INR)',
    'Current Owner',
    'Case Status',
    'Settlement Status',
    'Case Age (Days)',
    'Latest Feedback',
  ].join(',');

  const lines = rows.map((r) =>
    [
      r.client_name,
      r.agreement_id,
      r.customer_name,
      r.mobile_number,
      r.city,
      r.bucket,
      (Number(r.emi_amount_paise) / 100).toFixed(2),
      (Number(r.principal_outstanding_paise) / 100).toFixed(2),
      (Number(r.approximate_foreclosure_amount_paise) / 100).toFixed(2),
      r.owner_name,
      r.case_status,
      r.settlement_status,
      r.case_age_days,
      r.last_feedback,
    ]
      .map(escapeCsv)
      .join(',')
  );

  db.prepare(
    `INSERT INTO export_logs (organization_id, client_id, user_id, export_type, filters_json, row_count, created_at)
     VALUES (?, ?, ?, 'CASES_CSV', ?, ?, ?)`
  ).run(
    req.user!.organization_id,
    req.query.clientId ? Number(req.query.clientId) : null,
    req.user!.id,
    JSON.stringify(req.query),
    rows.length,
    nowUtcIso()
  );

  auditFromReq(req, {
    clientId: req.query.clientId ? Number(req.query.clientId) : null,
    action: 'CASES_EXPORTED_CSV',
    entityType: 'case_export',
    after: { rowCount: rows.length },
  });

  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename="mahavtaar_cases_export.csv"');
  res.send([header, ...lines].join('\n'));
});

casesRouter.get('/:id', (req: AuthedRequest, res) => {
  const caseId = Number(req.params.id);
  const user = req.user!;

  const caseRow = db
    .prepare(
      `SELECT c.*, cl.name AS client_name, cl.code AS client_code,
              u.name AS owner_name, u.email AS owner_email
       FROM cases c
       JOIN clients cl ON cl.id = c.client_id
       LEFT JOIN users u ON u.id = c.current_owner_id
       WHERE c.id = ? AND c.organization_id = ?`
    )
    .get(caseId, user.organization_id) as Record<string, unknown> | undefined;

  if (!caseRow) {
    res.status(404).json({ error: 'Case not found.' });
    return;
  }

  if (!userCanAccessClient(user, Number(caseRow.client_id))) {
    res.status(403).json({ error: 'Forbidden: unauthorized client access.' });
    return;
  }

  if (user.role_code === 'EMPLOYEE' && Number(caseRow.current_owner_id) !== user.id) {
    res.status(403).json({ error: 'Forbidden: you can only inspect cases actively assigned to you.' });
    return;
  }

  const ownershipHistory = db
    .prepare(
      `SELECT oh.*, owner.name AS owner_name, owner.email AS owner_email,
              assigner.name AS assigned_by_name
       FROM case_ownership_history oh
       JOIN users owner ON owner.id = oh.owner_id
       LEFT JOIN users assigner ON assigner.id = oh.assigned_by
       WHERE oh.case_id = ?
       ORDER BY oh.assigned_at DESC, oh.id DESC`
    )
    .all(caseId);

  const attributesHistory = db
    .prepare(
      `SELECT ah.*, u.name AS changed_by_name
       FROM case_attributes_history ah
       LEFT JOIN users u ON u.id = ah.changed_by
       WHERE ah.case_id = ?
       ORDER BY ah.effective_from DESC, ah.id DESC`
    )
    .all(caseId);

  const statusHistory = db
    .prepare(
      `SELECT sh.*, u.name AS changed_by_name
       FROM case_status_history sh
       LEFT JOIN users u ON u.id = sh.changed_by
       WHERE sh.case_id = ?
       ORDER BY sh.created_at DESC, sh.id DESC`
    )
    .all(caseId);

  const feedback = db
    .prepare(
      `SELECT cf.*, u.name AS user_name, u.role_code AS user_role
       FROM case_feedback cf
       JOIN users u ON u.id = cf.user_id
       WHERE cf.case_id = ?
       ORDER BY cf.created_at DESC, cf.id DESC`
    )
    .all(caseId);

  const paymentHistory = db
    .prepare(
      `SELECT pt.id, pt.source_reference, pt.amount_paise, pt.payment_type, pt.actual_payment_at,
              pt.decision, pt.attribution_status, owner.name AS attributed_owner_name
       FROM payment_transactions pt
       LEFT JOIN users owner ON owner.id = pt.attributed_owner_id
       WHERE pt.case_id = ?
       ORDER BY pt.actual_payment_at DESC, pt.id DESC`
    )
    .all(caseId);

  res.json({
    caseRecord: caseRow,
    ownershipHistory,
    attributesHistory,
    statusHistory,
    feedback,
    paymentHistory,
  });
});

casesRouter.post('/:id/feedback', (req: AuthedRequest, res) => {
  const caseId = Number(req.params.id);
  const user = req.user!;
  const caseRow = db
    .prepare('SELECT * FROM cases WHERE id = ? AND organization_id = ?')
    .get(caseId, user.organization_id) as Record<string, unknown> | undefined;

  if (!caseRow) {
    res.status(404).json({ error: 'Case not found.' });
    return;
  }
  if (!userCanAccessClient(user, Number(caseRow.client_id))) {
    res.status(403).json({ error: 'Forbidden: unauthorized client access.' });
    return;
  }
  if (user.role_code === 'EMPLOYEE' && Number(caseRow.current_owner_id) !== user.id) {
    res.status(403).json({ error: 'Forbidden: only the current assigned executive can record feedback.' });
    return;
  }

  const feedbackType = String(req.body?.feedback_type || 'Call Follow-Up').trim();
  const contactStatus = req.body?.contact_status ? String(req.body.contact_status).trim() : null;
  const remarks = String(req.body?.remarks || '').trim();
  const nextFollowUpAt = req.body?.next_follow_up_at ? String(req.body.next_follow_up_at).trim() : null;

  if (!remarks) {
    res.status(400).json({ error: 'Feedback remarks are required.' });
    return;
  }

  const now = nowUtcIso();
  db.prepare(
    `INSERT INTO case_feedback (
      organization_id, client_id, case_id, user_id, feedback_type, contact_status, remarks, next_follow_up_at, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    user.organization_id,
    Number(caseRow.client_id),
    caseId,
    user.id,
    feedbackType,
    contactStatus,
    remarks,
    nextFollowUpAt,
    now
  );

  db.prepare(
    `UPDATE cases SET last_feedback = ?, last_contact_at = ?, updated_at = ? WHERE id = ?`
  ).run(remarks, now, now, caseId);

  auditFromReq(req, {
    clientId: Number(caseRow.client_id),
    action: 'CASE_FEEDBACK_RECORDED',
    entityType: 'case',
    entityId: caseId,
    after: { feedbackType, contactStatus, remarks },
  });

  res.status(201).json({ ok: true });
});
