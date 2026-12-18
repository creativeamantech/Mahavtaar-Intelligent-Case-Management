import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Router } from 'express';
import multer from 'multer';
import { db, getUploadsBaseDir, nowUtcIso, parseAmountToPaise, withTransaction } from '../db.ts';
import {
  checkRateLimit,
  getAuthorizedClientIds,
  requireAuth,
  requireRole,
  resolveSafeStoragePath,
  sanitizeCsvCell,
  userCanAccessClient,
  validateUploadedFileBuffer,
} from '../security.ts';
import type { AuthedRequest } from '../security.ts';
import { auditFromReq } from '../audit.ts';

export const casesRouter = Router();
export const ownershipRouter = Router();
casesRouter.use(requireAuth);
ownershipRouter.use(requireAuth);

const docUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024 },
});

const ALLOWED_DOC_EXTS = new Set([
  '.pdf',
  '.png',
  '.jpg',
  '.jpeg',
  '.csv',
  '.xlsx',
  '.xls',
  '.txt',
  '.doc',
  '.docx',
]);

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

  const settlementStatus = String(req.query.settlementStatus || '').trim().toUpperCase();
  if (settlementStatus) {
    where.push('c.settlement_status = ?');
    params.push(settlementStatus);
  }

  const paidState = String(req.query.paidState || '').toUpperCase();
  if (paidState === 'PAID' || paidState === 'FULLY_SETTLED' || paidState === 'SETTLED') {
    where.push("c.settlement_status = 'FULLY_SETTLED'");
  } else if (paidState === 'PARTIALLY_PAID') {
    where.push("c.settlement_status = 'PARTIALLY_PAID'");
  } else if (paidState === 'UNPAID') {
    where.push("c.settlement_status = 'UNPAID'");
  } else if (paidState === 'PENDING_REVIEW') {
    where.push(
      "EXISTS (SELECT 1 FROM payment_transactions pt WHERE pt.case_id = c.id AND pt.decision = 'PENDING_REVIEW')"
    );
  } else if (paidState === 'PENDING_SETTLEMENT' || paidState === 'PENDING_SETTLEMENT_REVIEW') {
    where.push("c.settlement_status = 'PENDING_SETTLEMENT_REVIEW'");
  } else if (paidState === 'DISCREPANCY') {
    where.push('c.settlement_discrepancy_flag = 1');
  } else if (paidState === 'ROLLBACK') {
    where.push("c.case_status IN ('Rollback Assigned', 'Rollback Closed')");
  }

  const ownerId = req.query.ownerId ? Number(req.query.ownerId) : null;
  if (ownerId && user.role_code === 'MANAGEMENT' && assignedState !== 'UNASSIGNED') {
    where.push('c.current_owner_id = ?');
    params.push(ownerId);
  }

  const minPos = req.query.minPos !== undefined && req.query.minPos !== '' ? parseAmountToPaise(req.query.minPos) : null;
  const maxPos = req.query.maxPos !== undefined && req.query.maxPos !== '' ? parseAmountToPaise(req.query.maxPos) : null;
  if (minPos !== null) {
    where.push('c.principal_outstanding_paise >= ?');
    params.push(minPos);
  }
  if (maxPos !== null) {
    where.push('c.principal_outstanding_paise <= ?');
    params.push(maxPos);
  }

  const minEmi = req.query.minEmi !== undefined && req.query.minEmi !== '' ? parseAmountToPaise(req.query.minEmi) : null;
  const maxEmi = req.query.maxEmi !== undefined && req.query.maxEmi !== '' ? parseAmountToPaise(req.query.maxEmi) : null;
  if (minEmi !== null) {
    where.push('c.emi_amount_paise >= ?');
    params.push(minEmi);
  }
  if (maxEmi !== null) {
    where.push('c.emi_amount_paise <= ?');
    params.push(maxEmi);
  }

  const minAge = req.query.minAge !== undefined && req.query.minAge !== '' ? Number(req.query.minAge) : null;
  const maxAge = req.query.maxAge !== undefined && req.query.maxAge !== '' ? Number(req.query.maxAge) : null;
  if (minAge !== null && Number.isFinite(minAge)) {
    where.push('c.case_age_days >= ?');
    params.push(Math.round(minAge));
  }
  if (maxAge !== null && Number.isFinite(maxAge)) {
    where.push('c.case_age_days <= ?');
    params.push(Math.round(maxAge));
  }

  const agreementIdsRaw = String(req.query.agreementIds || '').trim();
  if (agreementIdsRaw) {
    const idsList = Array.from(
      new Set(
        agreementIdsRaw
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean)
      )
    ).slice(0, 500);
    if (idsList.length > 0) {
      where.push(`c.agreement_id IN (${idsList.map(() => '?').join(',')})`);
      params.push(...idsList);
    }
  }

  const search = String(req.query.search || '').trim();
  if (search) {
    const q = `%${search}%`;
    where.push(
      '(c.agreement_id LIKE ? OR c.customer_name LIKE ? OR c.mobile_number LIKE ? OR COALESCE(c.city, \'\') LIKE ? OR COALESCE(u.name, \'\') LIKE ? OR cl.name LIKE ?)'
    );
    params.push(q, q, q, q, q, q);
  }

  return { whereSql: where.join(' AND '), params, forbidden: false };
}

casesRouter.get('/saved-filters', (req: AuthedRequest, res) => {
  const scope = String(req.query.scope || 'CASES').toUpperCase();
  const rows = db
    .prepare(
      `SELECT id, client_id, scope, name, filters_json, created_at, updated_at
       FROM saved_filters
       WHERE organization_id = ? AND user_id = ? AND scope = ?
       ORDER BY updated_at DESC, id DESC`
    )
    .all(req.user!.organization_id, req.user!.id, scope) as Array<Record<string, unknown>>;

  res.json({
    filters: rows.map((r) => ({
      id: Number(r.id),
      client_id: r.client_id ? Number(r.client_id) : null,
      scope: String(r.scope),
      name: String(r.name),
      filters: JSON.parse(String(r.filters_json || '{}')),
      created_at: String(r.created_at),
      updated_at: String(r.updated_at),
    })),
  });
});

casesRouter.post('/saved-filters', (req: AuthedRequest, res) => {
  const name = String(req.body?.name || '').trim();
  const scope = String(req.body?.scope || 'CASES').toUpperCase();
  const clientId = req.body?.clientId ? Number(req.body.clientId) : null;
  const rawFilters = (req.body?.filters || {}) as Record<string, unknown>;

  if (!name) {
    res.status(400).json({ error: 'Filter preset name is required.' });
    return;
  }
  if (!['CASES', 'ALLOCATION'].includes(scope)) {
    res.status(400).json({ error: 'Invalid filter scope.' });
    return;
  }

  const sanitizedFilters = { ...rawFilters };
  delete sanitizedFilters.caseIds;
  delete sanitizedFilters.excludeCaseIds;

  const now = nowUtcIso();
  const info = db
    .prepare(
      `INSERT INTO saved_filters (organization_id, user_id, client_id, scope, name, filters_json, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      req.user!.organization_id,
      req.user!.id,
      clientId,
      scope,
      name,
      JSON.stringify(sanitizedFilters),
      now,
      now
    );

  res.status(201).json({
    filter: {
      id: Number(info.lastInsertRowid),
      client_id: clientId,
      scope,
      name,
      filters: sanitizedFilters,
      created_at: now,
      updated_at: now,
    },
  });
});

casesRouter.delete('/saved-filters/:filterId', (req: AuthedRequest, res) => {
  const filterId = Number(req.params.filterId);
  const existing = db
    .prepare('SELECT id FROM saved_filters WHERE id = ? AND organization_id = ? AND user_id = ?')
    .get(filterId, req.user!.organization_id, req.user!.id);
  if (!existing) {
    res.status(404).json({ error: 'Saved filter not found.' });
    return;
  }
  db.prepare('DELETE FROM saved_filters WHERE id = ?').run(filterId);
  res.json({ ok: true });
});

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
              c.case_status, c.settlement_status, c.is_locked, c.settlement_discrepancy_flag, c.case_age_days,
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
      .map(sanitizeCsvCell)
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

  const notes =
    user.role_code === 'MANAGEMENT'
      ? db
          .prepare(
            `SELECT cn.id, cn.case_id, cn.user_id, cn.note_text, cn.is_internal, cn.created_at,
                    u.name AS user_name, u.role_code AS user_role
             FROM case_notes cn
             JOIN users u ON u.id = cn.user_id
             WHERE cn.case_id = ?
             ORDER BY cn.created_at DESC, cn.id DESC`
          )
          .all(caseId)
      : db
          .prepare(
            `SELECT cn.id, cn.case_id, cn.user_id, cn.note_text, cn.is_internal, cn.created_at,
                    u.name AS user_name, u.role_code AS user_role
             FROM case_notes cn
             JOIN users u ON u.id = cn.user_id
             WHERE cn.case_id = ? AND (cn.is_internal = 0 OR cn.user_id = ?)
             ORDER BY cn.created_at DESC, cn.id DESC`
          )
          .all(caseId, user.id);

  const documents = db
    .prepare(
      `SELECT cd.id, cd.case_id, cd.document_name, cd.document_type, cd.uploaded_by, cd.created_at,
              u.name AS uploaded_by_name
       FROM case_documents cd
       JOIN users u ON u.id = cd.uploaded_by
       WHERE cd.case_id = ?
       ORDER BY cd.created_at DESC, cd.id DESC`
    )
    .all(caseId);

  const settlementEvents = db
    .prepare(
      `SELECT cse.*, u.name AS actor_name
       FROM case_settlement_events cse
       LEFT JOIN users u ON u.id = cse.actor_id
       WHERE cse.case_id = ?
       ORDER BY cse.created_at DESC, cse.id DESC`
    )
    .all(caseId);

  res.json({
    caseRecord: caseRow,
    ownershipHistory,
    attributesHistory,
    statusHistory,
    feedback,
    paymentHistory,
    notes,
    documents,
    settlementEvents,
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

casesRouter.post('/:id/notes', (req: AuthedRequest, res) => {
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
    res.status(403).json({ error: 'Forbidden: only the assigned executive can add notes to this case.' });
    return;
  }

  const noteText = String(req.body?.note_text || '').trim();
  if (!noteText) {
    res.status(400).json({ error: 'Note text is required.' });
    return;
  }
  const isInternal =
    user.role_code === 'MANAGEMENT' ? (req.body?.is_internal === false ? 0 : 1) : 0;

  const now = nowUtcIso();
  const info = db
    .prepare(
      `INSERT INTO case_notes (organization_id, client_id, case_id, user_id, note_text, is_internal, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    )
    .run(user.organization_id, Number(caseRow.client_id), caseId, user.id, noteText, isInternal, now);

  auditFromReq(req, {
    clientId: Number(caseRow.client_id),
    action: 'CASE_NOTE_ADDED',
    entityType: 'case_note',
    entityId: Number(info.lastInsertRowid),
    after: { caseId, isInternal: Boolean(isInternal) },
  });

  res.status(201).json({ ok: true, id: Number(info.lastInsertRowid) });
});

casesRouter.post('/:id/documents', docUpload.single('file'), (req: AuthedRequest, res) => {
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
    res.status(403).json({ error: 'Forbidden: only the assigned executive can upload case documents.' });
    return;
  }
  if (!checkRateLimit('doc_upload', String(user.id), 30, 60_000)) {
    res.status(429).json({ error: 'Too many document uploads. Please wait a moment.' });
    return;
  }
  if (!req.file) {
    res.status(400).json({ error: 'Please select a document file to upload.' });
    return;
  }

  const ext = path.extname(req.file.originalname || '').toLowerCase();
  if (!ALLOWED_DOC_EXTS.has(ext)) {
    res.status(400).json({
      error: 'Unsupported document extension. Allowed: PDF, PNG, JPG, CSV, XLS, XLSX, TXT, DOC, DOCX.',
    });
    return;
  }
  const magicCheck = validateUploadedFileBuffer(req.file.buffer, req.file.originalname, 'document');
  if (!magicCheck.valid && ext !== '.doc' && ext !== '.xls') {
    res.status(400).json({ error: magicCheck.error || 'Invalid document file contents.' });
    return;
  }

  const baseName = path.basename(req.file.originalname || `document${ext}`).replace(/[^\w.\- ]+/g, '_');
  const documentName = String(req.body?.document_name || baseName).trim() || baseName;
  const documentType = String(req.body?.document_type || 'Supporting Document').trim() || 'Supporting Document';

  const relPath = path.join('cases', String(caseId), `${crypto.randomUUID()}${ext}`);
  const uploadsRoot = getUploadsBaseDir();
  const absTarget = resolveSafeStoragePath(uploadsRoot, relPath);
  fs.mkdirSync(path.dirname(absTarget), { recursive: true });
  fs.writeFileSync(absTarget, req.file.buffer);

  const now = nowUtcIso();
  const info = db
    .prepare(
      `INSERT INTO case_documents (
        organization_id, client_id, case_id, document_name, document_type, storage_path, uploaded_by, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      user.organization_id,
      Number(caseRow.client_id),
      caseId,
      documentName,
      documentType,
      relPath,
      user.id,
      now
    );

  const docId = Number(info.lastInsertRowid);
  auditFromReq(req, {
    clientId: Number(caseRow.client_id),
    action: 'CASE_DOCUMENT_UPLOADED',
    entityType: 'case_document',
    entityId: docId,
    after: { caseId, documentName, documentType },
  });

  res.status(201).json({
    ok: true,
    document: {
      id: docId,
      case_id: caseId,
      document_name: documentName,
      document_type: documentType,
      uploaded_by: user.id,
      uploaded_by_name: user.name,
      created_at: now,
    },
  });
});

casesRouter.get('/:id/documents/:docId/download', (req: AuthedRequest, res) => {
  const caseId = Number(req.params.id);
  const docId = Number(req.params.docId);
  const user = req.user!;

  const doc = db
    .prepare(
      `SELECT cd.*, c.current_owner_id
       FROM case_documents cd
       JOIN cases c ON c.id = cd.case_id
       WHERE cd.id = ? AND cd.case_id = ? AND cd.organization_id = ?`
    )
    .get(docId, caseId, user.organization_id) as Record<string, unknown> | undefined;

  if (!doc) {
    res.status(404).json({ error: 'Document not found.' });
    return;
  }
  if (!userCanAccessClient(user, Number(doc.client_id))) {
    res.status(403).json({ error: 'Forbidden: unauthorized client access.' });
    return;
  }
  if (user.role_code === 'EMPLOYEE' && Number(doc.current_owner_id) !== user.id) {
    res.status(403).json({ error: 'Forbidden: you can only download documents for cases actively assigned to you.' });
    return;
  }

  try {
    const absPath = resolveSafeStoragePath(getUploadsBaseDir(), String(doc.storage_path));
    if (!fs.existsSync(absPath)) {
      res.status(404).json({ error: 'Stored document file no longer exists on server.' });
      return;
    }
    const safeDownloadName = String(doc.document_name || 'document')
      .replace(/["\r\n\\]/g, '_')
      .slice(0, 180);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Disposition', `attachment; filename="${safeDownloadName}"`);
    res.sendFile(absPath);
  } catch {
    res.status(403).json({ error: 'Forbidden: invalid document storage reference.' });
  }
});

casesRouter.delete('/:id/documents/:docId', requireRole('MANAGEMENT'), (req: AuthedRequest, res) => {
  const caseId = Number(req.params.id);
  const docId = Number(req.params.docId);
  const user = req.user!;

  const doc = db
    .prepare('SELECT * FROM case_documents WHERE id = ? AND case_id = ? AND organization_id = ?')
    .get(docId, caseId, user.organization_id) as Record<string, unknown> | undefined;

  if (!doc) {
    res.status(404).json({ error: 'Document not found.' });
    return;
  }
  if (!userCanAccessClient(user, Number(doc.client_id))) {
    res.status(403).json({ error: 'Forbidden: unauthorized client scope.' });
    return;
  }

  try {
    const absPath = resolveSafeStoragePath(getUploadsBaseDir(), String(doc.storage_path));
    if (fs.existsSync(absPath)) {
      fs.unlinkSync(absPath);
    }
  } catch {
    // ignore unlink error if already missing or invalid path, proceed with DB cleanup
  }

  db.prepare('DELETE FROM case_documents WHERE id = ?').run(docId);
  auditFromReq(req, {
    clientId: Number(doc.client_id),
    action: 'CASE_DOCUMENT_DELETED',
    entityType: 'case_document',
    entityId: docId,
    before: { documentName: doc.document_name, documentType: doc.document_type },
  });

  res.json({ ok: true });
});

casesRouter.post('/:id/restriction', requireRole('MANAGEMENT'), (req: AuthedRequest, res) => {
  const caseId = Number(req.params.id);
  const user = req.user!;
  const action = String(req.body?.action || '').toUpperCase();
  const reason = String(req.body?.reason || '').trim();

  if (!['RESTRICT', 'CLEAR'].includes(action)) {
    res.status(400).json({ error: 'action must be RESTRICT or CLEAR.' });
    return;
  }
  if (!reason) {
    res.status(400).json({ error: 'Governance reason/remarks are mandatory.' });
    return;
  }

  const caseRow = db
    .prepare('SELECT * FROM cases WHERE id = ? AND organization_id = ?')
    .get(caseId, user.organization_id) as Record<string, unknown> | undefined;

  if (!caseRow) {
    res.status(404).json({ error: 'Case not found.' });
    return;
  }
  if (!userCanAccessClient(user, Number(caseRow.client_id))) {
    res.status(403).json({ error: 'Forbidden: unauthorized client scope.' });
    return;
  }

  if (
    caseRow.settlement_status === 'FULLY_SETTLED' ||
    caseRow.case_status === 'Closed Settled' ||
    caseRow.case_status === 'Rollback Assigned' ||
    caseRow.case_status === 'Rollback Closed'
  ) {
    res.status(409).json({
      error: `Cannot alter restriction state for settled/rollback case (${caseRow.case_status}).`,
    });
    return;
  }

  const now = nowUtcIso();
  try {
    const result = withTransaction(() => {
      const oldStatus = String(caseRow.case_status);
      let nextStatus = oldStatus;
      let nextLocked = Number(caseRow.is_locked);

      if (action === 'RESTRICT') {
        nextStatus = 'Restricted / Under Review';
        nextLocked = 1;
      } else {
        // Restore appropriate non-restricted status
        if (caseRow.current_owner_id !== null) {
          const pendingRel = db
            .prepare("SELECT id FROM case_release_requests WHERE case_id = ? AND status = 'PENDING'")
            .get(caseId);
          nextStatus = pendingRel ? 'Release Requested' : 'Active';
        } else {
          const prevNonRestricted = db
            .prepare(
              `SELECT new_status FROM case_status_history
               WHERE case_id = ? AND new_status != 'Restricted / Under Review'
               ORDER BY id DESC LIMIT 1`
            )
            .get(caseId) as { new_status: string } | undefined;
          nextStatus = prevNonRestricted?.new_status === 'Ready to Assign' ? 'Ready to Assign' : 'Unassigned';
        }
        nextLocked = 0;
      }

      db.prepare(
        `UPDATE cases SET case_status = ?, is_locked = ?, version = version + 1, updated_at = ? WHERE id = ?`
      ).run(nextStatus, nextLocked, now, caseId);

      db.prepare(
        `INSERT INTO case_status_history (organization_id, client_id, case_id, old_status, new_status, changed_by, reason, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        user.organization_id,
        Number(caseRow.client_id),
        caseId,
        oldStatus,
        nextStatus,
        user.id,
        `${action === 'RESTRICT' ? 'Restricted / Under Review' : 'Restriction cleared'}: ${reason}`,
        now
      );

      auditFromReq(req, {
        clientId: Number(caseRow.client_id),
        action: action === 'RESTRICT' ? 'CASE_RESTRICTED' : 'CASE_RESTRICTION_CLEARED',
        entityType: 'case',
        entityId: caseId,
        before: { case_status: oldStatus, is_locked: caseRow.is_locked },
        after: { case_status: nextStatus, is_locked: nextLocked, reason },
      });

      return { nextStatus, isLocked: Boolean(nextLocked) };
    });

    res.json({ ok: true, ...result });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to update restriction.' });
  }
});

casesRouter.patch('/:id/attributes', requireRole('MANAGEMENT'), (req: AuthedRequest, res) => {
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
    res.status(403).json({ error: 'Forbidden: unauthorized client scope.' });
    return;
  }

  const body = req.body ?? {};
  const customerName =
    body.customer_name !== undefined ? String(body.customer_name).trim() : String(caseRow.customer_name);
  if (!customerName) {
    res.status(400).json({ error: 'Customer name cannot be blank.' });
    return;
  }

  const mobileNumber =
    body.mobile_number !== undefined
      ? body.mobile_number
        ? String(body.mobile_number).trim()
        : null
      : (caseRow.mobile_number as string | null);
  const city =
    body.city !== undefined ? (body.city ? String(body.city).trim() : null) : (caseRow.city as string | null);
  const bucket =
    body.bucket !== undefined
      ? body.bucket
        ? String(body.bucket).trim()
        : null
      : (caseRow.bucket as string | null);

  let emiPaise = Number(caseRow.emi_amount_paise);
  if (body.emi_amount !== undefined) {
    const parsed = parseAmountToPaise(body.emi_amount);
    if (parsed === null) {
      res.status(400).json({ error: 'Invalid EMI amount.' });
      return;
    }
    emiPaise = parsed;
  }

  let posPaise = Number(caseRow.principal_outstanding_paise);
  if (body.principal_outstanding !== undefined) {
    const parsed = parseAmountToPaise(body.principal_outstanding);
    if (parsed === null) {
      res.status(400).json({ error: 'Invalid Principal Outstanding amount.' });
      return;
    }
    posPaise = parsed;
  }

  let fcPaise = Number(caseRow.approximate_foreclosure_amount_paise);
  if (body.approximate_foreclosure_amount !== undefined) {
    const parsed = parseAmountToPaise(body.approximate_foreclosure_amount);
    if (parsed === null) {
      res.status(400).json({ error: 'Invalid Foreclosure amount.' });
      return;
    }
    fcPaise = parsed;
  }

  const ageDays =
    body.case_age_days !== undefined
      ? Math.max(0, Math.round(Number(body.case_age_days)))
      : Number(caseRow.case_age_days);
  if (!Number.isFinite(ageDays)) {
    res.status(400).json({ error: 'Invalid case age in days.' });
    return;
  }

  const reason = String(body.reason || 'Controlled attribute correction').trim();
  const now = nowUtcIso();

  const diffs: Array<[string, string | null, string | null]> = [
    ['customer_name', String(caseRow.customer_name ?? ''), customerName],
    ['mobile_number', caseRow.mobile_number ? String(caseRow.mobile_number) : null, mobileNumber],
    ['city', caseRow.city ? String(caseRow.city) : null, city],
    ['bucket', caseRow.bucket ? String(caseRow.bucket) : null, bucket],
    ['emi_amount_paise', String(caseRow.emi_amount_paise), String(emiPaise)],
    ['principal_outstanding_paise', String(caseRow.principal_outstanding_paise), String(posPaise)],
    [
      'approximate_foreclosure_amount_paise',
      String(caseRow.approximate_foreclosure_amount_paise),
      String(fcPaise),
    ],
    ['case_age_days', String(caseRow.case_age_days), String(ageDays)],
  ].filter(([, oldVal, newVal]) => (oldVal ?? '') !== (newVal ?? '')) as Array<
    [string, string | null, string | null]
  >;

  withTransaction(() => {
    const insertAttrStmt = db.prepare(
      `INSERT INTO case_attributes_history (
        organization_id, client_id, case_id, attribute_name, old_value, new_value,
        effective_from, changed_by, import_batch_id, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, ?)`
    );
    for (const [attr, oldVal, newVal] of diffs) {
      insertAttrStmt.run(
        user.organization_id,
        Number(caseRow.client_id),
        caseId,
        attr,
        oldVal,
        newVal,
        now,
        user.id,
        now
      );
    }

    db.prepare(
      `UPDATE cases SET
         customer_name = ?, mobile_number = ?, city = ?, bucket = ?,
         emi_amount_paise = ?, principal_outstanding_paise = ?,
         approximate_foreclosure_amount_paise = ?, case_age_days = ?,
         version = version + 1, updated_at = ?
       WHERE id = ?`
    ).run(customerName, mobileNumber, city, bucket, emiPaise, posPaise, fcPaise, ageDays, now, caseId);

    auditFromReq(req, {
      clientId: Number(caseRow.client_id),
      action: 'CASE_ATTRIBUTES_CORRECTED',
      entityType: 'case',
      entityId: caseId,
      before: { reason, diffsCount: diffs.length },
      after: {
        reason,
        changedFields: diffs.map(([attr, oldVal, newVal]) => ({ attr, oldVal, newVal })),
      },
    });
  });

  res.json({ ok: true, changedCount: diffs.length });
});

ownershipRouter.get('/:caseId', (req: AuthedRequest, res) => {
  const caseId = Number(req.params.caseId);
  const user = req.user!;
  const caseRow = db
    .prepare('SELECT id, client_id, agreement_id, current_owner_id FROM cases WHERE id = ? AND organization_id = ?')
    .get(caseId, user.organization_id) as
    | { id: number; client_id: number; agreement_id: string; current_owner_id: number | null }
    | undefined;

  if (!caseRow) {
    res.status(404).json({ error: 'Case not found.' });
    return;
  }
  if (!userCanAccessClient(user, caseRow.client_id)) {
    res.status(403).json({ error: 'Forbidden: unauthorized client access.' });
    return;
  }
  if (user.role_code === 'EMPLOYEE' && caseRow.current_owner_id !== user.id) {
    res.status(403).json({ error: 'Forbidden: you can only view ownership history for your own active cases.' });
    return;
  }

  const ownershipHistory = db
    .prepare(
      `SELECT oh.*, owner.name AS owner_name, owner.email AS owner_email, assigner.name AS assigned_by_name
       FROM case_ownership_history oh
       JOIN users owner ON owner.id = oh.owner_id
       LEFT JOIN users assigner ON assigner.id = oh.assigned_by
       WHERE oh.case_id = ?
       ORDER BY oh.assigned_at DESC, oh.id DESC`
    )
    .all(caseId);

  res.json({ caseId, agreementId: caseRow.agreement_id, ownershipHistory });
});
