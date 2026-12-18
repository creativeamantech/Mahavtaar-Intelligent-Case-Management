import crypto from 'node:crypto';
import { Router } from 'express';
import multer from 'multer';
import { db, nowUtcIso, parseAmountToPaise, withTransaction } from '../db.ts';
import {
  checkRateLimit,
  requireAuth,
  requireRole,
  safeParseSpreadsheet,
  sanitizeCsvCell,
  userCanAccessClient,
} from '../security.ts';
import type { AuthedRequest } from '../security.ts';
import { auditFromReq } from '../audit.ts';
import {
  runSmartAllocationEngine,
  type AllocationConfig,
  type AllocationMethod,
  type CandidateCase,
  type CandidateExecutive,
  type PlannedAssignment,
} from '../services/allocationEngine.ts';

export const allocationsRouter = Router();
allocationsRouter.use(requireAuth, requireRole('MANAGEMENT'));

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024 },
});

function loadCandidateCases(
  orgId: number,
  clientId: number,
  selection: {
    caseIds?: number[];
    agreementIds?: string[];
    excludeCaseIds?: number[];
    filters?: {
      assignedState?: string;
      bucket?: string;
      city?: string;
      minPos?: number;
      maxPos?: number;
      minEmi?: number;
      maxEmi?: number;
      minForeclosure?: number;
      maxForeclosure?: number;
      minAge?: number;
      maxAge?: number;
      previousOwnerId?: number;
      releaseReason?: string;
      releaseDateFrom?: string;
      releaseDateTo?: string;
    };
  }
): CandidateCase[] {
  const where: string[] = ['c.organization_id = ?', 'c.client_id = ?'];
  const params: (string | number)[] = [orgId, clientId];

  if (Array.isArray(selection.caseIds) && selection.caseIds.length > 0) {
    where.push(`c.id IN (${selection.caseIds.map(() => '?').join(',')})`);
    params.push(...selection.caseIds.map(Number));
  } else if (Array.isArray(selection.agreementIds) && selection.agreementIds.length > 0) {
    where.push(`c.agreement_id IN (${selection.agreementIds.map(() => '?').join(',')})`);
    params.push(...selection.agreementIds.map((s) => String(s).trim()));
  } else if (selection.filters) {
    const f = selection.filters;
    if (f.assignedState === 'UNASSIGNED') {
      where.push("c.current_owner_id IS NULL AND c.case_status IN ('Unassigned', 'Ready to Assign')");
    } else if (f.assignedState === 'READY_TO_ASSIGN') {
      where.push("c.case_status = 'Ready to Assign'");
    } else if (f.assignedState === 'ASSIGNED') {
      where.push('c.current_owner_id IS NOT NULL');
    }
    if (f.bucket) {
      where.push('c.bucket = ?');
      params.push(f.bucket);
    }
    if (f.city) {
      where.push('c.city = ?');
      params.push(f.city);
    }
    const addMoneyFilter = (col: string, op: '>=' | '<=', raw: unknown, label: string) => {
      if (raw !== undefined && raw !== null && String(raw).trim() !== '') {
        const val = parseAmountToPaise(raw);
        if (val === null) {
          throw new Error(`Invalid ${label} amount "${String(raw)}". Use up to 2 decimal places.`);
        }
        where.push(`${col} ${op} ?`);
        params.push(val);
      }
    };
    addMoneyFilter('c.principal_outstanding_paise', '>=', f.minPos, 'min POS');
    addMoneyFilter('c.principal_outstanding_paise', '<=', f.maxPos, 'max POS');
    addMoneyFilter('c.emi_amount_paise', '>=', f.minEmi, 'min EMI');
    addMoneyFilter('c.emi_amount_paise', '<=', f.maxEmi, 'max EMI');
    addMoneyFilter('c.approximate_foreclosure_amount_paise', '>=', f.minForeclosure, 'min Foreclosure');
    addMoneyFilter('c.approximate_foreclosure_amount_paise', '<=', f.maxForeclosure, 'max Foreclosure');
    if (f.minAge !== undefined && f.minAge !== null && String(f.minAge) !== '' && Number.isFinite(Number(f.minAge))) {
      where.push('c.case_age_days >= ?');
      params.push(Math.round(Number(f.minAge)));
    }
    if (f.maxAge !== undefined && f.maxAge !== null && String(f.maxAge) !== '' && Number.isFinite(Number(f.maxAge))) {
      where.push('c.case_age_days <= ?');
      params.push(Math.round(Number(f.maxAge)));
    }
    if (f.previousOwnerId) {
      where.push(
        `EXISTS (SELECT 1 FROM case_release_history rh WHERE rh.id = (SELECT MAX(id) FROM case_release_history WHERE case_id = c.id) AND rh.previous_owner_id = ?)`
      );
      params.push(Number(f.previousOwnerId));
    }
    if (f.releaseReason) {
      where.push(
        `EXISTS (SELECT 1 FROM case_release_history rh WHERE rh.id = (SELECT MAX(id) FROM case_release_history WHERE case_id = c.id) AND rh.release_reason = ?)`
      );
      params.push(String(f.releaseReason));
    }
    if (f.releaseDateFrom) {
      where.push(
        `EXISTS (SELECT 1 FROM case_release_history rh WHERE rh.id = (SELECT MAX(id) FROM case_release_history WHERE case_id = c.id) AND rh.released_at >= ?)`
      );
      params.push(`${f.releaseDateFrom}T00:00:00.000Z`);
    }
    if (f.releaseDateTo) {
      where.push(
        `EXISTS (SELECT 1 FROM case_release_history rh WHERE rh.id = (SELECT MAX(id) FROM case_release_history WHERE case_id = c.id) AND rh.released_at <= ?)`
      );
      params.push(`${f.releaseDateTo}T23:59:59.999Z`);
    }
  }

  if (Array.isArray(selection.excludeCaseIds) && selection.excludeCaseIds.length > 0) {
    where.push(`c.id NOT IN (${selection.excludeCaseIds.map(() => '?').join(',')})`);
    params.push(...selection.excludeCaseIds.map(Number));
  }

  return db
    .prepare(
      `SELECT c.id, c.agreement_id, c.customer_name, c.city, c.bucket,
              c.emi_amount_paise, c.principal_outstanding_paise, c.approximate_foreclosure_amount_paise,
              c.case_age_days, c.current_owner_id, u.name AS current_owner_name,
              c.case_status, c.settlement_status, c.is_locked, c.version
       FROM cases c
       LEFT JOIN users u ON u.id = c.current_owner_id
       WHERE ${where.join(' AND ')}
       ORDER BY c.id ASC`
    )
    .all(...params) as unknown as CandidateCase[];
}

function loadCandidateExecutives(orgId: number, clientId: number, executiveIds: number[]): CandidateExecutive[] {
  if (executiveIds.length === 0) return [];
  const ph = executiveIds.map(() => '?').join(',');
  const rows = db
    .prepare(
      `SELECT u.id, u.name, u.email, u.city,
              COALESCE(ecs.max_active_cases, 250) AS max_active_cases,
              COALESCE(ecs.max_active_pos_paise, 2500000000) AS max_active_pos_paise,
              COALESCE(ecs.default_weight, 1.0) AS default_weight,
              ecs.eligible_cities_json, ecs.eligible_buckets_json,
              COUNT(DISTINCT CASE WHEN c.case_status IN ('Active', 'Release Requested') THEN c.id END) AS current_active_cases,
              COALESCE(SUM(CASE WHEN c.case_status IN ('Active', 'Release Requested') THEN c.principal_outstanding_paise ELSE 0 END), 0) AS current_active_pos_paise
       FROM users u
       LEFT JOIN executive_capacity_settings ecs ON ecs.user_id = u.id
       LEFT JOIN cases c ON c.current_owner_id = u.id AND c.organization_id = u.organization_id
       WHERE u.organization_id = ? AND u.role_code = 'EMPLOYEE' AND u.is_active = 1
         AND u.id IN (${ph})
         AND EXISTS (SELECT 1 FROM user_client_permissions ucp WHERE ucp.user_id = u.id AND ucp.client_id = ? AND ucp.can_view = 1)
       GROUP BY u.id
       ORDER BY u.name ASC`
    )
    .all(orgId, ...executiveIds, clientId) as Array<Record<string, unknown>>;

  return rows.map((r) => ({
    id: Number(r.id),
    name: String(r.name),
    email: String(r.email),
    city: r.city ? String(r.city) : null,
    current_active_cases: Number(r.current_active_cases || 0),
    current_active_pos_paise: Number(r.current_active_pos_paise || 0),
    max_active_cases: Number(r.max_active_cases || 250),
    max_active_pos_paise: Number(r.max_active_pos_paise || 2500000000),
    default_weight: Number(r.default_weight || 1.0),
    eligible_cities: r.eligible_cities_json ? JSON.parse(String(r.eligible_cities_json)) : [],
    eligible_buckets: r.eligible_buckets_json ? JSON.parse(String(r.eligible_buckets_json)) : [],
  }));
}

function savePreviewSnapshot(params: {
  organizationId: number;
  clientId: number;
  operatorId: number;
  method: string;
  config: Record<string, unknown>;
  assignments: PlannedAssignment[];
  summary: Record<string, unknown>;
}): string {
  const token = crypto.randomUUID();
  const now = nowUtcIso();
  const expiresAt = new Date(Date.now() + 30 * 60_000).toISOString();
  const versions: Record<number, number> = {};
  for (const a of params.assignments) {
    versions[a.caseId] = a.version;
  }

  db.prepare(
    `INSERT INTO allocation_preview_results (
      preview_token, organization_id, client_id, operator_id, method, config_json,
      case_versions_json, summary_json, assignments_json, expires_at, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    token,
    params.organizationId,
    params.clientId,
    params.operatorId,
    params.method,
    JSON.stringify(params.config),
    JSON.stringify(versions),
    JSON.stringify(params.summary),
    JSON.stringify(params.assignments),
    expiresAt,
    now
  );

  return token;
}

allocationsRouter.get('/filters-meta', (req: AuthedRequest, res) => {
  const clientId = Number(req.query.clientId);
  if (!clientId || !userCanAccessClient(req.user!, clientId)) {
    res.status(400).json({ error: 'Valid authorized clientId is required.' });
    return;
  }
  const orgId = req.user!.organization_id;
  const buckets = (
    db
      .prepare(
        "SELECT DISTINCT bucket FROM cases WHERE organization_id = ? AND client_id = ? AND bucket IS NOT NULL AND bucket != '' ORDER BY bucket ASC"
      )
      .all(orgId, clientId) as { bucket: string }[]
  ).map((r) => r.bucket);

  const cities = (
    db
      .prepare(
        "SELECT DISTINCT city FROM cases WHERE organization_id = ? AND client_id = ? AND city IS NOT NULL AND city != '' ORDER BY city ASC"
      )
      .all(orgId, clientId) as { city: string }[]
  ).map((r) => r.city);

  const previousExecutives = db
    .prepare(
      `SELECT DISTINCT u.id, u.name
       FROM case_release_history rh
       JOIN users u ON u.id = rh.previous_owner_id
       WHERE rh.organization_id = ? AND rh.client_id = ?
       ORDER BY u.name ASC`
    )
    .all(orgId, clientId) as Array<{ id: number; name: string }>;

  const releaseReasons = (
    db
      .prepare(
        `SELECT DISTINCT release_reason FROM case_release_history
         WHERE organization_id = ? AND client_id = ? AND release_reason IS NOT NULL AND release_reason != ''
         ORDER BY release_reason ASC`
      )
      .all(orgId, clientId) as { release_reason: string }[]
  ).map((r) => r.release_reason);

  res.json({ buckets, cities, previousExecutives, releaseReasons });
});

allocationsRouter.post('/select-summary', (req: AuthedRequest, res) => {
  const clientId = Number(req.body?.clientId);
  if (!clientId || !userCanAccessClient(req.user!, clientId)) {
    res.status(400).json({ error: 'Valid authorized clientId is required.' });
    return;
  }
  try {
    const cases = loadCandidateCases(req.user!.organization_id, clientId, req.body?.selection || {});
    const totalPosPaise = cases.reduce((acc, c) => acc + c.principal_outstanding_paise, 0);
    const searchExclude = String(req.body?.excludeSearch || '').trim().toLowerCase();
    const filteredForList = searchExclude
      ? cases.filter(
          (c) =>
            c.agreement_id.toLowerCase().includes(searchExclude) ||
            c.customer_name.toLowerCase().includes(searchExclude) ||
            (c.city || '').toLowerCase().includes(searchExclude)
        )
      : cases;

    res.json({
      selectedCount: cases.length,
      totalPosPaise,
      sampleCases: filteredForList.slice(0, 120),
    });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Invalid filter parameters.' });
  }
});

allocationsRouter.post('/preview', (req: AuthedRequest, res) => {
  const clientId = Number(req.body?.clientId);
  const method = String(req.body?.method || 'EQUAL') as AllocationMethod;
  const executiveIds = Array.isArray(req.body?.executiveIds)
    ? req.body.executiveIds.map(Number).filter(Boolean)
    : [];
  const config = (req.body?.config || {}) as AllocationConfig;

  if (!clientId || !userCanAccessClient(req.user!, clientId)) {
    res.status(400).json({ error: 'Valid authorized clientId is required.' });
    return;
  }
  if (executiveIds.length === 0) {
    res.status(400).json({ error: 'Select at least one authorized executive.' });
    return;
  }

  const cases = loadCandidateCases(req.user!.organization_id, clientId, req.body?.selection || {});
  if (cases.length === 0) {
    res.status(400).json({ error: 'No matching cases found for the selected criteria.' });
    return;
  }

  const executives = loadCandidateExecutives(req.user!.organization_id, clientId, executiveIds);
  if (executives.length === 0) {
    res.status(400).json({ error: 'Selected executives are inactive or not authorized for this client.' });
    return;
  }

  try {
    const preview = runSmartAllocationEngine(method, cases, executives, config);
    const previewToken = savePreviewSnapshot({
      organizationId: req.user!.organization_id,
      clientId,
      operatorId: req.user!.id,
      method,
      config: { ...config, resolvedSeed: preview.resolvedSeed, importMethod: 'SMART_ENGINE' },
      assignments: preview.assignments,
      summary: {
        perExecutive: preview.perExecutive,
        bucketDistribution: preview.bucketDistribution,
        cityDistribution: preview.cityDistribution,
        tierDistribution: preview.tierDistribution,
      },
    });

    res.json({
      previewToken,
      ...preview,
      assignmentsPreview: preview.assignments.slice(0, 100),
    });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Allocation preview failed.' });
  }
});

allocationsRouter.post('/commit', (req: AuthedRequest, res) => {
  const previewToken = String(req.body?.previewToken || '').trim();
  const strategyId = req.body?.strategyId ? Number(req.body.strategyId) : null;
  if (!previewToken) {
    res.status(400).json({ error: 'previewToken is required to commit allocation.' });
    return;
  }

  const orgId = req.user!.organization_id;
  const previewRow = db
    .prepare('SELECT * FROM allocation_preview_results WHERE preview_token = ? AND organization_id = ?')
    .get(previewToken, orgId) as Record<string, unknown> | undefined;

  if (!previewRow) {
    res.status(404).json({ error: 'Allocation preview expired or not found. Please generate a new preview.' });
    return;
  }
  if (new Date(String(previewRow.expires_at)).getTime() <= Date.now()) {
    db.prepare('DELETE FROM allocation_preview_results WHERE id = ?').run(Number(previewRow.id));
    res.status(409).json({ error: 'Allocation preview expired. Please regenerate preview before committing.' });
    return;
  }

  const clientId = Number(previewRow.client_id);
  if (!userCanAccessClient(req.user!, clientId)) {
    res.status(403).json({ error: 'Forbidden: unauthorized client scope.' });
    return;
  }

  const assignments = JSON.parse(String(previewRow.assignments_json)) as PlannedAssignment[];
  const expectedVersions = JSON.parse(String(previewRow.case_versions_json)) as Record<string, number>;
  const config = JSON.parse(String(previewRow.config_json)) as Record<string, unknown>;

  if (assignments.length === 0) {
    res.status(400).json({ error: 'Cannot commit an empty allocation batch.' });
    return;
  }

  const now = nowUtcIso();
  try {
    const result = withTransaction(() => {
      // Revalidate every case version and lock eligibility atomically
      const checkCaseStmt = db.prepare(
        'SELECT id, agreement_id, version, case_status, settlement_status, is_locked, current_owner_id FROM cases WHERE id = ? AND organization_id = ? AND client_id = ?'
      );

      for (const a of assignments) {
        const live = checkCaseStmt.get(a.caseId, orgId, clientId) as Record<string, unknown> | undefined;
        if (!live) {
          throw new Error(`Case ${a.agreementId} no longer exists. Preview invalidated.`);
        }
        if (Number(live.version) !== Number(expectedVersions[String(a.caseId)])) {
          throw new Error(
            `Case ${a.agreementId} was modified concurrently since preview. Please regenerate preview.`
          );
        }
        if (
          live.case_status === 'Closed Settled' ||
          live.settlement_status === 'FULLY_SETTLED' ||
          live.case_status === 'Release Requested' ||
          live.case_status === 'Rollback Assigned' ||
          live.case_status === 'Rollback Closed' ||
          Number(live.is_locked) === 1
        ) {
          throw new Error(`Case ${a.agreementId} is no longer eligible (${live.case_status}).`);
        }
      }

      const totalPosPaise = assignments.reduce((acc, a) => acc + a.posPaise, 0);
      const batchRes = db
        .prepare(
          `INSERT INTO allocation_batches (
            organization_id, client_id, method, import_method, original_file_name,
            operator_id, strategy_id, config_json, total_cases, total_pos_paise, status, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'COMMITTED', ?)`
        )
        .run(
          orgId,
          clientId,
          String(previewRow.method),
          String(config.importMethod || 'SMART_ENGINE'),
          config.originalFileName ? String(config.originalFileName) : null,
          req.user!.id,
          strategyId,
          String(previewRow.config_json),
          assignments.length,
          totalPosPaise,
          now
        );
      const batchId = Number(batchRes.lastInsertRowid);

      const closeOwnStmt = db.prepare(
        `UPDATE case_ownership_history SET released_at = ?, release_reference = ?
         WHERE case_id = ? AND released_at IS NULL`
      );
      const insertOwnStmt = db.prepare(
        `INSERT INTO case_ownership_history (
          organization_id, client_id, case_id, owner_id, assigned_at, released_at,
          assignment_type, assigned_by, assignment_batch_id, created_at
        ) VALUES (?, ?, ?, ?, ?, NULL, ?, ?, ?, ?)`
      );
      const updateCaseStmt = db.prepare(
        `UPDATE cases SET current_owner_id = ?, case_status = 'Active', version = version + 1, updated_at = ?
         WHERE id = ?`
      );
      const insertStatusStmt = db.prepare(
        `INSERT INTO case_status_history (organization_id, client_id, case_id, old_status, new_status, changed_by, reason, created_at)
         VALUES (?, ?, ?, ?, 'Active', ?, ?, ?)`
      );
      const insertItemStmt = db.prepare(
        `INSERT INTO allocation_batch_items (
          batch_id, case_id, agreement_id, previous_owner_id, new_owner_id,
          assigned_pos_paise, metric_tier, status, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, 'ASSIGNED', ?)`
      );

      const execStats = new Map<number, { count: number; posPaise: number }>();

      for (const a of assignments) {
        if (a.previousOwnerId !== null) {
          closeOwnStmt.run(now, `BATCH_${batchId}`, a.caseId);
        }
        insertOwnStmt.run(
          orgId,
          clientId,
          a.caseId,
          a.newOwnerId,
          now,
          String(previewRow.method),
          req.user!.id,
          batchId,
          now
        );
        updateCaseStmt.run(a.newOwnerId, now, a.caseId);
        insertStatusStmt.run(
          orgId,
          clientId,
          a.caseId,
          a.previousOwnerId ? 'Active' : 'Unassigned',
          req.user!.id,
          `Allocated via ${previewRow.method} (Batch #${batchId})`,
          now
        );
        insertItemStmt.run(
          batchId,
          a.caseId,
          a.agreementId,
          a.previousOwnerId,
          a.newOwnerId,
          a.posPaise,
          a.metricTier,
          now
        );

        const cur = execStats.get(a.newOwnerId) ?? { count: 0, posPaise: 0 };
        cur.count += 1;
        cur.posPaise += a.posPaise;
        execStats.set(a.newOwnerId, cur);
      }

      const insertExecStmt = db.prepare(
        `INSERT INTO allocation_executives (batch_id, executive_id, assigned_count, assigned_pos_paise)
         VALUES (?, ?, ?, ?)`
      );
      for (const [execId, st] of execStats.entries()) {
        insertExecStmt.run(batchId, execId, st.count, st.posPaise);
      }

      db.prepare(
        `INSERT INTO allocation_audit (organization_id, client_id, batch_id, operator_id, action, details_json, created_at)
         VALUES (?, ?, ?, ?, 'ALLOCATION_BATCH_COMMITTED', ?, ?)`
      ).run(
        orgId,
        clientId,
        batchId,
        req.user!.id,
        JSON.stringify({
          method: previewRow.method,
          totalCases: assignments.length,
          totalPosPaise,
          overrideCapacity: Boolean(config.overrideCapacity),
        }),
        now
      );

      db.prepare('DELETE FROM allocation_preview_results WHERE id = ?').run(Number(previewRow.id));

      auditFromReq(req, {
        clientId,
        action: 'ALLOCATION_COMMITTED',
        entityType: 'allocation_batch',
        entityId: batchId,
        after: {
          method: previewRow.method,
          totalCases: assignments.length,
          totalPosPaise,
          overrideCapacity: Boolean(config.overrideCapacity),
        },
      });

      return { batchId, totalCases: assignments.length, totalPosPaise };
    });

    res.json({ ok: true, ...result });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Atomic allocation commit failed.';
    res.status(409).json({ error: message });
  }
});

// --- BULK EXCEL / PASTE ASSIGNMENT ---

allocationsRouter.get('/bulk-template.csv', (_req, res) => {
  const csv = [
    'Agreement ID,Executive Name',
    'AGR187329826,Rahul Sharma',
    'AGR187329827,Amit Verma',
    'AGR187329828,Priya Nair',
  ].join('\n');
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename="bulk_assignment_template.csv"');
  res.send(csv);
});

allocationsRouter.post('/bulk-parse', upload.single('file'), (req: AuthedRequest, res) => {
  if (!checkRateLimit('bulk-alloc', String(req.user!.id), 20, 60_000)) {
    res.status(429).json({ error: 'Too many bulk allocation uploads. Please wait a minute.' });
    return;
  }
  const clientId = Number(req.body?.clientId);
  if (!clientId || !userCanAccessClient(req.user!, clientId)) {
    res.status(400).json({ error: 'Valid authorized clientId is required.' });
    return;
  }
  if (!req.file) {
    res.status(400).json({ error: 'Please upload an Excel or CSV file to inspect columns.' });
    return;
  }
  try {
    const parsed = safeParseSpreadsheet(req.file.buffer, req.file.originalname);
    const rows = parsed.rows;
    const headers = parsed.headers;
    const agrCandidates = headers.filter((k) => /agreement|lan|account|loan/i.test(k));
    const execCandidates = headers.filter((k) => /executive|owner|employee|agent|user/i.test(k));
    const agreementCol = agrCandidates[0] || headers[0] || '';
    const executiveCol = execCandidates[0] || headers[1] || '';
    const ambiguous = agrCandidates.length !== 1 || execCandidates.length > 1;

    res.json({
      fileName: req.file.originalname,
      totalRows: rows.length,
      headers,
      sampleRows: rows.slice(0, 6),
      suggestedMapping: { agreementCol, executiveCol },
      ambiguous,
    });
  } catch (err) {
    res.status(400).json({
      error: err instanceof Error ? `Could not read spreadsheet: ${err.message}` : 'Invalid spreadsheet.',
    });
  }
});

allocationsRouter.post('/bulk-validate', upload.single('file'), (req: AuthedRequest, res) => {
  if (!checkRateLimit('bulk-alloc', String(req.user!.id), 20, 60_000)) {
    res.status(429).json({ error: 'Too many bulk allocation validations. Please wait a minute.' });
    return;
  }
  const clientId = Number(req.body?.clientId);
  const mode = String(req.body?.mode || 'PASTE'); // EXCEL or PASTE
  const allowReassign = req.body?.allowReassign === 'true' || req.body?.allowReassign === true;
  const defaultExecutiveId = req.body?.defaultExecutiveId ? Number(req.body.defaultExecutiveId) : null;
  const stripInvalid = req.body?.stripInvalid === 'true' || req.body?.stripInvalid === true;
  const explicitAgrCol = req.body?.agreementCol ? String(req.body.agreementCol) : '';
  const explicitExecCol = req.body?.executiveCol ? String(req.body.executiveCol) : '';

  if (!clientId || !userCanAccessClient(req.user!, clientId)) {
    res.status(400).json({ error: 'Valid authorized clientId is required.' });
    return;
  }

  const orgId = req.user!.organization_id;
  const parsedPairs: Array<{ rowNumber: number; agreementId: string; executiveName: string }> = [];
  let fileName: string | null = null;

  if (mode === 'EXCEL') {
    if (!req.file) {
      res.status(400).json({ error: 'Please upload an Excel or CSV file.' });
      return;
    }
    fileName = req.file.originalname;
    try {
      const parsed = safeParseSpreadsheet(req.file.buffer, req.file.originalname);
      parsed.rows.forEach((r, idx) => {
        const keys = Object.keys(r);
        const agrKey = explicitAgrCol && keys.includes(explicitAgrCol)
          ? explicitAgrCol
          : keys.find((k) => /agreement|lan|account|loan/i.test(k)) || keys[0];
        const execKey = explicitExecCol && keys.includes(explicitExecCol)
          ? explicitExecCol
          : keys.find((k) => /executive|owner|employee|agent|user/i.test(k)) || keys[1];
        parsedPairs.push({
          rowNumber: idx + 2,
          agreementId: String(r[agrKey] ?? '').trim(),
          executiveName: execKey ? String(r[execKey] ?? '').trim() : '',
        });
      });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? `Could not read spreadsheet: ${err.message}` : 'Invalid spreadsheet.',
      });
      return;
    }
  } else {
    const rawText = String(req.body?.pasteText || '').trim();
    if (!rawText) {
      res.status(400).json({ error: 'Paste area is empty.' });
      return;
    }
    const lines = rawText.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    lines.forEach((line, idx) => {
      // Skip obvious header row
      if (idx === 0 && /agreement/i.test(line) && /executive|owner|name/i.test(line)) return;
      const parts = line.includes('\t')
        ? line.split('\t')
        : line.includes(',')
          ? line.split(',')
          : [line];
      parsedPairs.push({
        rowNumber: idx + 1,
        agreementId: String(parts[0] ?? '').trim(),
        executiveName: String(parts[1] ?? '').trim(),
      });
    });
  }

  if (parsedPairs.length === 0) {
    res.status(400).json({ error: 'No rows detected to validate.' });
    return;
  }

  const allUsers = db
    .prepare('SELECT id, name, email, role_code, is_active FROM users WHERE organization_id = ?')
    .all(orgId) as Array<{ id: number; name: string; email: string; role_code: string; is_active: number }>;

  const authorizedUserIds = new Set(
    (
      db
        .prepare('SELECT user_id FROM user_client_permissions WHERE organization_id = ? AND client_id = ? AND can_view = 1')
        .all(orgId, clientId) as { user_id: number }[]
    ).map((r) => r.user_id)
  );

  const seenAgreements = new Set<string>();
  const validAssignments: PlannedAssignment[] = [];
  const errors: Array<{ rowNumber: number; agreementId: string; executiveName: string; errorCode: string; errorMessage: string }> = [];

  for (const row of parsedPairs) {
    if (!row.agreementId) {
      errors.push({ ...row, errorCode: 'INVALID_DATA', errorMessage: 'Agreement ID is blank' });
      continue;
    }
    if (seenAgreements.has(row.agreementId)) {
      errors.push({ ...row, errorCode: 'DUPLICATE_AGREEMENT', errorMessage: `Duplicate Agreement ID "${row.agreementId}" in batch` });
      continue;
    }
    seenAgreements.add(row.agreementId);

    const caseRow = db
      .prepare(
        `SELECT c.*, u.name AS current_owner_name
         FROM cases c
         LEFT JOIN users u ON u.id = c.current_owner_id
         WHERE c.organization_id = ? AND c.client_id = ? AND c.agreement_id = ?`
      )
      .get(orgId, clientId, row.agreementId) as (CandidateCase & { current_owner_name: string | null }) | undefined;

    if (!caseRow) {
      errors.push({ ...row, errorCode: 'AGREEMENT_NOT_FOUND', errorMessage: 'Agreement ID not found for selected client' });
      continue;
    }
    if (caseRow.case_status === 'Closed Settled' || caseRow.settlement_status === 'FULLY_SETTLED') {
      errors.push({ ...row, errorCode: 'CASE_SETTLED', errorMessage: 'Case is already closed & settled (FULLY_SETTLED)' });
      continue;
    }
    if (caseRow.case_status === 'Rollback Assigned' || caseRow.case_status === 'Rollback Closed' || caseRow.is_locked) {
      errors.push({ ...row, errorCode: 'ROLLBACK_LOCKED', errorMessage: 'Case is rollback-locked' });
      continue;
    }
    if (caseRow.case_status === 'Release Requested') {
      errors.push({ ...row, errorCode: 'PENDING_RELEASE', errorMessage: 'Case has pending release request' });
      continue;
    }
    if (!allowReassign && caseRow.current_owner_id !== null) {
      errors.push({
        ...row,
        errorCode: 'ALREADY_ASSIGNED',
        errorMessage: `Case already assigned to ${caseRow.current_owner_name || 'executive'}`,
      });
      continue;
    }

    let exec: { id: number; name: string; role_code: string; is_active: number } | undefined;
    if (row.executiveName) {
      const q = row.executiveName.toLowerCase();
      exec = allUsers.find((u) => u.name.toLowerCase() === q || u.email.toLowerCase() === q);
    } else if (defaultExecutiveId) {
      exec = allUsers.find((u) => u.id === defaultExecutiveId);
    }

    if (!exec) {
      errors.push({ ...row, errorCode: 'EXECUTIVE_NOT_FOUND', errorMessage: `Executive "${row.executiveName || '(none)'}" not found` });
      continue;
    }
    if (exec.role_code !== 'EMPLOYEE') {
      errors.push({ ...row, errorCode: 'INVALID_EXECUTIVE_ROLE', errorMessage: `${exec.name} is not an Employee executive` });
      continue;
    }
    if (!exec.is_active) {
      errors.push({ ...row, errorCode: 'INACTIVE_EXECUTIVE', errorMessage: `Executive "${exec.name}" is inactive` });
      continue;
    }
    if (!authorizedUserIds.has(exec.id)) {
      errors.push({ ...row, errorCode: 'EXECUTIVE_UNAUTHORIZED', errorMessage: `Executive "${exec.name}" is not authorized for this client` });
      continue;
    }

    validAssignments.push({
      caseId: caseRow.id,
      agreementId: caseRow.agreement_id,
      customerName: caseRow.customer_name,
      city: caseRow.city,
      bucket: caseRow.bucket,
      posPaise: caseRow.principal_outstanding_paise,
      previousOwnerId: caseRow.current_owner_id,
      previousOwnerName: caseRow.current_owner_name,
      newOwnerId: exec.id,
      newOwnerName: exec.name,
      metricTier: null,
      version: caseRow.version,
    });
  }

  let previewToken: string | null = null;
  let failedBatchId: number | null = null;
  const methodLabel = mode === 'EXCEL' ? 'BULK_EXCEL' : 'BULK_PASTE';

  if (errors.length > 0 && !stripInvalid) {
    // Log failed batch atomically for full audit traceability & server-side CSV error export
    const now = nowUtcIso();
    failedBatchId = withTransaction(() => {
      const batchRes = db
        .prepare(
          `INSERT INTO allocation_batches (
            organization_id, client_id, method, import_method, original_file_name,
            operator_id, config_json, total_cases, total_pos_paise, status, error_summary, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, 'FAILED', ?, ?)`
        )
        .run(
          orgId,
          clientId,
          methodLabel,
          methodLabel,
          fileName,
          req.user!.id,
          JSON.stringify({ allowReassign, defaultExecutiveId, explicitAgrCol, explicitExecCol }),
          parsedPairs.length,
          `${errors.length} validation error(s) blocked strict batch`,
          now
        );
      const fId = Number(batchRes.lastInsertRowid);
      const errStmt = db.prepare(
        `INSERT INTO allocation_batch_errors (
          batch_id, row_number, agreement_id, error_message, raw_json, created_at
        ) VALUES (?, ?, ?, ?, ?, ?)`
      );
      for (const e of errors) {
        errStmt.run(
          fId,
          e.rowNumber,
          e.agreementId || `ROW_${e.rowNumber}`,
          e.errorMessage,
          JSON.stringify({ executive_name: e.executiveName || null, error_code: e.errorCode }),
          now
        );
      }
      db.prepare(
        `INSERT INTO allocation_audit (organization_id, client_id, batch_id, operator_id, action, details_json, created_at)
         VALUES (?, ?, ?, ?, 'ALLOCATION_BULK_FAILED', ?, ?)`
      ).run(orgId, clientId, fId, req.user!.id, JSON.stringify({ errorCount: errors.length, validCount: validAssignments.length }), now);

      auditFromReq(req, {
        clientId,
        action: 'ALLOCATION_BULK_FAILED',
        entityType: 'allocation_batch',
        entityId: fId,
        after: { errorCount: errors.length, totalRows: parsedPairs.length },
      });
      return fId;
    });
  } else if (validAssignments.length > 0 && (errors.length === 0 || stripInvalid)) {
    previewToken = savePreviewSnapshot({
      organizationId: orgId,
      clientId,
      operatorId: req.user!.id,
      method: methodLabel,
      config: { importMethod: methodLabel, originalFileName: fileName, stripInvalid },
      assignments: validAssignments,
      summary: { totalValid: validAssignments.length, errorsCount: errors.length },
    });
  }

  res.json({
    totalRows: parsedPairs.length,
    validCount: validAssignments.length,
    errorCount: errors.length,
    totalValidPosPaise: validAssignments.reduce((a, b) => a + b.posPaise, 0),
    validAssignments: validAssignments.slice(0, 100),
    errors,
    previewToken,
    failedBatchId,
  });
});

// --- STRATEGIES & BATCH HISTORY ---

allocationsRouter.get('/strategies', (req: AuthedRequest, res) => {
  const orgId = req.user!.organization_id;
  const rows = db
    .prepare(
      `SELECT s.*, u.name AS created_by_name, cl.name AS client_name
       FROM allocation_strategies s
       JOIN users u ON u.id = s.created_by
       LEFT JOIN clients cl ON cl.id = s.client_id
       WHERE s.organization_id = ?
       ORDER BY s.updated_at DESC`
    )
    .all(orgId) as Array<Record<string, unknown>>;

  const rulesRows = db
    .prepare(
      `SELECT r.* FROM allocation_strategy_rules r
       JOIN allocation_strategies s ON s.id = r.strategy_id
       WHERE s.organization_id = ?
       ORDER BY r.rule_order ASC`
    )
    .all(orgId) as Array<Record<string, unknown>>;

  const ruleMap = new Map<number, Array<Record<string, unknown>>>();
  for (const r of rulesRows) {
    const sid = Number(r.strategy_id);
    const list = ruleMap.get(sid) ?? [];
    list.push({
      rule_order: r.rule_order,
      rule_type: r.rule_type,
      rule_config: JSON.parse(String(r.rule_config_json || '{}')),
    });
    ruleMap.set(sid, list);
  }

  res.json({
    strategies: rows.map((r) => ({
      ...r,
      config: JSON.parse(String(r.config_json || '{}')),
      rules: ruleMap.get(Number(r.id)) ?? [],
    })),
  });
});

allocationsRouter.post('/strategies', (req: AuthedRequest, res) => {
  const name = String(req.body?.name || '').trim();
  const description = req.body?.description ? String(req.body.description).trim() : null;
  const method = String(req.body?.method || '').trim();
  const clientId = req.body?.clientId ? Number(req.body.clientId) : null;
  const rawConfig = { ...(req.body?.config || {}) } as Record<string, unknown>;
  // Never store raw caseIds snapshots inside reusable strategy templates
  if (rawConfig.filters && typeof rawConfig.filters === 'object') {
    const fCopy = { ...(rawConfig.filters as Record<string, unknown>) };
    delete fCopy.caseIds;
    delete fCopy.excludeCaseIds;
    rawConfig.filters = fCopy;
  }

  if (!name || !method) {
    res.status(400).json({ error: 'Strategy name and allocation method are required.' });
    return;
  }

  const now = nowUtcIso();
  const strategyId = withTransaction(() => {
    const info = db
      .prepare(
        `INSERT INTO allocation_strategies (
          organization_id, client_id, name, description, method, config_json, created_by, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        req.user!.organization_id,
        clientId,
        name,
        description,
        method,
        JSON.stringify(rawConfig),
        req.user!.id,
        now,
        now
      );
    const sid = Number(info.lastInsertRowid);

    db.prepare(
      `INSERT INTO allocation_strategy_rules (strategy_id, rule_order, rule_type, rule_config_json)
       VALUES (?, 1, ?, ?)`
    ).run(sid, method, JSON.stringify(rawConfig));

    auditFromReq(req, {
      clientId,
      action: 'ALLOCATION_STRATEGY_SAVED',
      entityType: 'allocation_strategy',
      entityId: sid,
      after: { name, method },
    });

    return sid;
  });

  res.status(201).json({ id: strategyId });
});

allocationsRouter.delete('/strategies/:id', (req: AuthedRequest, res) => {
  const id = Number(req.params.id);
  const existing = db
    .prepare('SELECT id FROM allocation_strategies WHERE id = ? AND organization_id = ?')
    .get(id, req.user!.organization_id);
  if (!existing) {
    res.status(404).json({ error: 'Strategy template not found.' });
    return;
  }
  db.prepare('DELETE FROM allocation_strategies WHERE id = ?').run(id);
  auditFromReq(req, {
    action: 'ALLOCATION_STRATEGY_DELETED',
    entityType: 'allocation_strategy',
    entityId: id,
  });
  res.json({ ok: true });
});

allocationsRouter.get('/batches', (req: AuthedRequest, res) => {
  const orgId = req.user!.organization_id;
  const rows = db
    .prepare(
      `SELECT ab.*, u.name AS operator_name, cl.name AS client_name
       FROM allocation_batches ab
       JOIN users u ON u.id = ab.operator_id
       JOIN clients cl ON cl.id = ab.client_id
       WHERE ab.organization_id = ?
       ORDER BY ab.id DESC
       LIMIT 30`
    )
    .all(orgId);
  res.json({ batches: rows });
});

allocationsRouter.get('/batches/:batchId', (req: AuthedRequest, res) => {
  const batchId = Number(req.params.batchId);
  const orgId = req.user!.organization_id;
  const batch = db
    .prepare(
      `SELECT ab.*, u.name AS operator_name, cl.name AS client_name
       FROM allocation_batches ab
       JOIN users u ON u.id = ab.operator_id
       JOIN clients cl ON cl.id = ab.client_id
       WHERE ab.id = ? AND ab.organization_id = ?`
    )
    .get(batchId, orgId);

  if (!batch) {
    res.status(404).json({ error: 'Allocation batch not found.' });
    return;
  }

  const items = db
    .prepare(
      `SELECT abi.*, prev_u.name AS previous_owner_name, new_u.name AS new_owner_name
       FROM allocation_batch_items abi
       LEFT JOIN users prev_u ON prev_u.id = abi.previous_owner_id
       LEFT JOIN users new_u ON new_u.id = abi.new_owner_id
       WHERE abi.batch_id = ?
       ORDER BY abi.id ASC
       LIMIT 200`
    )
    .all(batchId);

  const rawErrors = db
    .prepare(
      `SELECT id, batch_id, row_number, agreement_id, error_message, raw_json, created_at
       FROM allocation_batch_errors
       WHERE batch_id = ?
       ORDER BY id ASC
       LIMIT 500`
    )
    .all(batchId) as Array<Record<string, unknown>>;

  const errors = rawErrors.map((e) => {
    const raw = JSON.parse(String(e.raw_json || '{}')) as { executive_name?: string | null; error_code?: string };
    return {
      id: e.id,
      batch_id: e.batch_id,
      row_number: e.row_number,
      agreement_id: e.agreement_id,
      executive_name: raw.executive_name ?? null,
      error_code: raw.error_code ?? 'VALIDATION_ERROR',
      error_message: e.error_message,
      created_at: e.created_at,
    };
  });

  const executives = db
    .prepare(
      `SELECT ae.*, u.name AS executive_name
       FROM allocation_executives ae
       JOIN users u ON u.id = ae.executive_id
       WHERE ae.batch_id = ?
       ORDER BY ae.assigned_pos_paise DESC`
    )
    .all(batchId);

  res.json({ batch, items, errors, executives });
});

allocationsRouter.get('/batches/:batchId/errors.csv', (req: AuthedRequest, res) => {
  const batchId = Number(req.params.batchId);
  const batch = db
    .prepare('SELECT id FROM allocation_batches WHERE id = ? AND organization_id = ?')
    .get(batchId, req.user!.organization_id);
  if (!batch) {
    res.status(404).json({ error: 'Allocation batch not found.' });
    return;
  }
  const items = db
    .prepare(
      'SELECT row_number, agreement_id, error_message, raw_json FROM allocation_batch_errors WHERE batch_id = ? ORDER BY id ASC'
    )
    .all(batchId) as Array<Record<string, unknown>>;

  const lines = ['Row Number,Agreement ID,Executive Name,Error Code,Error Message'];
  for (const r of items) {
    const raw = JSON.parse(String(r.raw_json || '{}')) as { executive_name?: string | null; error_code?: string };
    lines.push(
      [r.row_number, r.agreement_id, raw.executive_name || '', raw.error_code || 'VALIDATION_ERROR', r.error_message]
        .map(sanitizeCsvCell)
        .join(',')
    );
  }

  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="bulk_allocation_errors_${batchId}.csv"`);
  res.send(lines.join('\n'));
});
