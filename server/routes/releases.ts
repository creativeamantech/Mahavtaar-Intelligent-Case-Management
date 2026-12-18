import { Router } from 'express';
import { db, nowUtcIso, parseAmountToPaise, withTransaction } from '../db.ts';
import {
  getAuthorizedClientIds,
  requireAuth,
  requireRole,
  userCanAccessClient,
} from '../security.ts';
import type { AuthedRequest } from '../security.ts';
import { auditFromReq } from '../audit.ts';

export const releasesRouter = Router();
releasesRouter.use(requireAuth);

const DEFAULT_RELEASE_REASONS = [
  'Customer not contactable',
  'Wrong contact details',
  'Customer shifted',
  'Customer dispute',
  'Dealer issue',
  'Fraud concern',
  'Customer unavailable',
  'Repeated unsuccessful attempts',
  'Other',
];

releasesRouter.get('/reasons', (req: AuthedRequest, res) => {
  const row = db
    .prepare("SELECT setting_value_json FROM system_settings WHERE organization_id = ? AND setting_key = 'release_reasons'")
    .get(req.user!.organization_id) as { setting_value_json: string } | undefined;
  let reasons = DEFAULT_RELEASE_REASONS;
  if (row) {
    try {
      const parsed = JSON.parse(row.setting_value_json);
      if (Array.isArray(parsed) && parsed.length > 0) reasons = parsed.map(String);
    } catch {
      // fallback to defaults
    }
  }
  res.json({ reasons });
});

releasesRouter.put('/reasons', requireRole('MANAGEMENT'), (req: AuthedRequest, res) => {
  const reasons = Array.isArray(req.body?.reasons)
    ? req.body.reasons.map((r: unknown) => String(r || '').trim()).filter(Boolean)
    : [];
  if (reasons.length === 0) {
    res.status(400).json({ error: 'Provide at least one release reason.' });
    return;
  }
  const now = nowUtcIso();
  db.prepare(
    `INSERT INTO system_settings (organization_id, setting_key, setting_value_json, updated_by, updated_at)
     VALUES (?, 'release_reasons', ?, ?, ?)
     ON CONFLICT (organization_id, setting_key) DO UPDATE SET
       setting_value_json = excluded.setting_value_json,
       updated_by = excluded.updated_by,
       updated_at = excluded.updated_at`
  ).run(req.user!.organization_id, JSON.stringify(Array.from(new Set(reasons))), req.user!.id, now);

  auditFromReq(req, {
    action: 'RELEASE_REASONS_UPDATED',
    entityType: 'system_settings',
    after: { reasons },
  });
  res.json({ ok: true, reasons: Array.from(new Set(reasons)) });
});

// List release requests (Management sees all authorized; Employee sees own requests)
releasesRouter.get('/', (req: AuthedRequest, res) => {
  const user = req.user!;
  const authorizedIds = getAuthorizedClientIds(user);
  if (authorizedIds.length === 0) {
    res.json({ requests: [] });
    return;
  }

  const clientId = req.query.clientId ? Number(req.query.clientId) : null;
  if (clientId && !userCanAccessClient(user, clientId)) {
    res.status(403).json({ error: 'Forbidden: unauthorized client scope.' });
    return;
  }
  const scopeClients = clientId ? [clientId] : authorizedIds;
  const ph = scopeClients.map(() => '?').join(',');
  const statusFilter = String(req.query.status || '').trim();

  const where: string[] = [
    'rr.organization_id = ?',
    `rr.client_id IN (${ph})`,
  ];
  const params: (string | number)[] = [user.organization_id, ...scopeClients];

  if (user.role_code === 'EMPLOYEE') {
    where.push('rr.employee_id = ?');
    params.push(user.id);
  }
  if (statusFilter) {
    where.push('rr.status = ?');
    params.push(statusFilter);
  }

  const rows = db
    .prepare(
      `SELECT rr.*, c.agreement_id, c.customer_name, c.mobile_number, c.city, c.bucket,
              c.principal_outstanding_paise, c.emi_amount_paise, c.last_contact_at,
              cl.name AS client_name,
              emp.name AS employee_name, emp.email AS employee_email,
              rev.name AS reviewed_by_name,
              (SELECT oh.assigned_at FROM case_ownership_history oh
               WHERE oh.case_id = c.id AND oh.owner_id = rr.employee_id AND oh.released_at IS NULL
               ORDER BY oh.id DESC LIMIT 1) AS active_assigned_at,
              (SELECT COUNT(*) FROM payment_transactions pt
               WHERE pt.case_id = c.id) AS payment_count,
              (SELECT COALESCE(SUM(pt.amount_paise), 0) FROM payment_transactions pt
               WHERE pt.case_id = c.id AND pt.decision = 'PAID') AS paid_amount_paise
       FROM case_release_requests rr
       JOIN cases c ON c.id = rr.case_id
       JOIN clients cl ON cl.id = rr.client_id
       JOIN users emp ON emp.id = rr.employee_id
       LEFT JOIN users rev ON rev.id = rr.reviewed_by
       WHERE ${where.join(' AND ')}
       ORDER BY CASE WHEN rr.status = 'PENDING' THEN 0 ELSE 1 END, rr.id DESC
       LIMIT 200`
    )
    .all(...params);

  res.json({ requests: rows });
});

// Employee submits batch/single release request (does NOT alter ownership until approved)
releasesRouter.post('/', (req: AuthedRequest, res) => {
  const user = req.user!;
  const caseIds: number[] = Array.isArray(req.body?.caseIds)
    ? req.body.caseIds.map(Number).filter(Boolean)
    : req.body?.caseId
      ? [Number(req.body.caseId)]
      : [];
  const releaseReason = String(req.body?.releaseReason || '').trim();
  const remarks = String(req.body?.remarks || '').trim();
  const lastFeedback = String(req.body?.lastFeedback || '').trim();

  if (caseIds.length === 0) {
    res.status(400).json({ error: 'Select at least one active case to request release.' });
    return;
  }
  if (!releaseReason || !remarks || !lastFeedback) {
    res.status(400).json({
      error: 'Release reason, remarks, and last action/feedback are mandatory.',
    });
    return;
  }

  const now = nowUtcIso();
  try {
    const createdIds = withTransaction(() => {
      const ids: number[] = [];
      for (const caseId of caseIds) {
        const c = db
          .prepare('SELECT * FROM cases WHERE id = ? AND organization_id = ?')
          .get(caseId, user.organization_id) as Record<string, unknown> | undefined;
        if (!c) throw new Error(`Case #${caseId} not found.`);
        if (!userCanAccessClient(user, Number(c.client_id))) {
          throw new Error(`Unauthorized client access for ${c.agreement_id}.`);
        }
        if (user.role_code === 'EMPLOYEE' && Number(c.current_owner_id) !== user.id) {
          throw new Error(`You are not the active owner of ${c.agreement_id}.`);
        }
        if (c.current_owner_id === null) {
          throw new Error(`Case ${c.agreement_id} has no active owner.`);
        }
        if (c.case_status !== 'Active') {
          throw new Error(`Case ${c.agreement_id} status is "${c.case_status}" and cannot be submitted for release.`);
        }
        const pendingDup = db
          .prepare("SELECT id FROM case_release_requests WHERE case_id = ? AND status = 'PENDING'")
          .get(caseId);
        if (pendingDup) {
          throw new Error(`Case ${c.agreement_id} already has a pending release request.`);
        }

        const ownerId = Number(c.current_owner_id);
        const info = db
          .prepare(
            `INSERT INTO case_release_requests (
              organization_id, client_id, case_id, employee_id, release_reason,
              remarks, last_feedback, status, submitted_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, 'PENDING', ?)`
          )
          .run(
            user.organization_id,
            Number(c.client_id),
            caseId,
            ownerId,
            releaseReason,
            remarks,
            lastFeedback,
            now
          );
        const reqId = Number(info.lastInsertRowid);
        ids.push(reqId);

        db.prepare(
          `UPDATE cases SET case_status = 'Release Requested', last_feedback = ?, version = version + 1, updated_at = ?
           WHERE id = ?`
        ).run(lastFeedback, now, caseId);

        db.prepare(
          `INSERT INTO case_status_history (organization_id, client_id, case_id, old_status, new_status, changed_by, reason, created_at)
           VALUES (?, ?, ?, 'Active', 'Release Requested', ?, ?, ?)`
        ).run(user.organization_id, Number(c.client_id), caseId, user.id, `Release requested: ${releaseReason}`, now);

        auditFromReq(req, {
          clientId: Number(c.client_id),
          action: 'RELEASE_REQUESTED',
          entityType: 'case_release_request',
          entityId: reqId,
          after: { caseId, agreementId: c.agreement_id, releaseReason },
        });
      }
      return ids;
    });

    res.status(201).json({ ok: true, requestIds: createdIds });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to submit release request.' });
  }
});

// Management approves, rejects, or returns release request for clarification
releasesRouter.post('/:id/review', requireRole('MANAGEMENT'), (req: AuthedRequest, res) => {
  const reqId = Number(req.params.id);
  const decision = String(req.body?.decision || '').toUpperCase();
  const reviewRemarks = String(req.body?.reviewRemarks || '').trim();

  if (!['APPROVE', 'REJECT', 'CLARIFICATION_REQUESTED'].includes(decision)) {
    res.status(400).json({ error: 'Decision must be APPROVE, REJECT, or CLARIFICATION_REQUESTED.' });
    return;
  }

  const orgId = req.user!.organization_id;
  const now = nowUtcIso();

  try {
    withTransaction(() => {
      const rr = db
        .prepare('SELECT * FROM case_release_requests WHERE id = ? AND organization_id = ?')
        .get(reqId, orgId) as Record<string, unknown> | undefined;

      if (!rr) throw new Error('Release request not found.');
      if (rr.status !== 'PENDING') throw new Error(`Release request is already "${rr.status}".`);
      if (!userCanAccessClient(req.user!, Number(rr.client_id))) {
        throw new Error('Unauthorized client scope.');
      }

      const caseId = Number(rr.case_id);
      const c = db.prepare('SELECT * FROM cases WHERE id = ?').get(caseId) as Record<string, unknown> | undefined;
      if (!c) throw new Error('Associated case record not found.');

      if (decision === 'APPROVE') {
        const prevOwnerId = Number(c.current_owner_id || rr.employee_id);
        db.prepare(
          `UPDATE case_ownership_history
           SET released_at = ?, release_reference = ?
           WHERE case_id = ? AND released_at IS NULL`
        ).run(now, `RELEASE_${reqId}`, caseId);

        // Eligible check before Ready to Assign
        const isLockedOrSettled =
          c.settlement_status === 'FULLY_SETTLED' || Number(c.is_locked) === 1;
        const nextStatus = isLockedOrSettled ? 'Restricted / Under Review' : 'Ready to Assign';

        db.prepare(
          `UPDATE cases SET current_owner_id = NULL, case_status = ?, version = version + 1, updated_at = ?
           WHERE id = ?`
        ).run(nextStatus, now, caseId);

        db.prepare(
          `UPDATE case_release_requests
           SET status = 'APPROVED', reviewed_by = ?, reviewed_at = ?, review_remarks = ?
           WHERE id = ?`
        ).run(req.user!.id, now, reviewRemarks || null, reqId);

        db.prepare(
          `INSERT INTO case_release_history (
            organization_id, client_id, case_id, release_request_id,
            previous_owner_id, release_reason, approved_by, released_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
        ).run(
          orgId,
          Number(rr.client_id),
          caseId,
          reqId,
          prevOwnerId,
          String(rr.release_reason),
          req.user!.id,
          now
        );

        db.prepare(
          `INSERT INTO case_status_history (organization_id, client_id, case_id, old_status, new_status, changed_by, reason, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
        ).run(
          orgId,
          Number(rr.client_id),
          caseId,
          String(c.case_status),
          nextStatus,
          req.user!.id,
          `Release approved (#${reqId})`,
          now
        );
      } else {
        const nextReqStatus = decision === 'REJECT' ? 'REJECTED' : 'CLARIFICATION_REQUESTED';
        db.prepare(
          `UPDATE case_release_requests
           SET status = ?, reviewed_by = ?, reviewed_at = ?, review_remarks = ?
           WHERE id = ?`
        ).run(nextReqStatus, req.user!.id, now, reviewRemarks || null, reqId);

        db.prepare(
          `UPDATE cases SET case_status = 'Active', version = version + 1, updated_at = ? WHERE id = ?`
        ).run(now, caseId);

        db.prepare(
          `INSERT INTO case_status_history (organization_id, client_id, case_id, old_status, new_status, changed_by, reason, created_at)
           VALUES (?, ?, ?, ?, 'Active', ?, ?, ?)`
        ).run(
          orgId,
          Number(rr.client_id),
          caseId,
          String(c.case_status),
          req.user!.id,
          `Release ${nextReqStatus.toLowerCase()}: ${reviewRemarks || 'Returned to executive'}`,
          now
        );
      }

      auditFromReq(req, {
        clientId: Number(rr.client_id),
        action: `RELEASE_${decision}`,
        entityType: 'case_release_request',
        entityId: reqId,
        after: { caseId, decision, reviewRemarks },
      });
    });

    res.json({ ok: true });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to review release request.' });
  }
});

// Employee resubmits release request returned for clarification
releasesRouter.post('/:id/resubmit', (req: AuthedRequest, res) => {
  const reqId = Number(req.params.id);
  const user = req.user!;
  const releaseReason = String(req.body?.releaseReason || '').trim();
  const remarks = String(req.body?.remarks || '').trim();
  const lastFeedback = String(req.body?.lastFeedback || '').trim();

  if (!releaseReason || !remarks || !lastFeedback) {
    res.status(400).json({ error: 'Release reason, remarks, and last feedback are mandatory for resubmission.' });
    return;
  }

  const now = nowUtcIso();
  try {
    withTransaction(() => {
      const rr = db
        .prepare('SELECT * FROM case_release_requests WHERE id = ? AND organization_id = ?')
        .get(reqId, user.organization_id) as Record<string, unknown> | undefined;

      if (!rr) throw new Error('Release request not found.');
      if (rr.status !== 'CLARIFICATION_REQUESTED') {
        throw new Error(`Only CLARIFICATION_REQUESTED items can be resubmitted (current: ${rr.status}).`);
      }
      if (!userCanAccessClient(user, Number(rr.client_id))) {
        throw new Error('Unauthorized client scope.');
      }

      const caseId = Number(rr.case_id);
      const c = db.prepare('SELECT * FROM cases WHERE id = ?').get(caseId) as Record<string, unknown> | undefined;
      if (!c) throw new Error('Associated case not found.');

      if (user.role_code === 'EMPLOYEE' && (Number(rr.employee_id) !== user.id || Number(c.current_owner_id) !== user.id)) {
        throw new Error('Forbidden: only the assigned executive can resubmit this clarification.');
      }
      if (c.case_status !== 'Active') {
        throw new Error(`Case status must be Active to resubmit release (currently ${c.case_status}).`);
      }

      db.prepare(
        `UPDATE case_release_requests
         SET release_reason = ?, remarks = ?, last_feedback = ?, status = 'PENDING', submitted_at = ?
         WHERE id = ?`
      ).run(releaseReason, remarks, lastFeedback, now, reqId);

      db.prepare(
        `UPDATE cases SET case_status = 'Release Requested', last_feedback = ?, version = version + 1, updated_at = ?
         WHERE id = ?`
      ).run(lastFeedback, now, caseId);

      db.prepare(
        `INSERT INTO case_status_history (organization_id, client_id, case_id, old_status, new_status, changed_by, reason, created_at)
         VALUES (?, ?, ?, 'Active', 'Release Requested', ?, ?, ?)`
      ).run(user.organization_id, Number(c.client_id), caseId, user.id, `Clarification resubmitted: ${releaseReason}`, now);

      auditFromReq(req, {
        clientId: Number(c.client_id),
        action: 'RELEASE_CLARIFICATION_RESUBMITTED',
        entityType: 'case_release_request',
        entityId: reqId,
        after: { caseId, releaseReason, remarks },
      });
    });

    res.json({ ok: true });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to resubmit release clarification.' });
  }
});

// Ready-to-Assign Pool (strictly excludes settled, locked, restricted, pending release)
releasesRouter.get('/ready-pool', requireRole('MANAGEMENT'), (req: AuthedRequest, res) => {
  const user = req.user!;
  const authorizedIds = getAuthorizedClientIds(user);
  if (authorizedIds.length === 0) {
    res.json({ rows: [], facets: { buckets: [], cities: [], reasons: [], previousExecutives: [] } });
    return;
  }

  const clientId = req.query.clientId ? Number(req.query.clientId) : null;
  if (clientId && !userCanAccessClient(user, clientId)) {
    res.status(403).json({ error: 'Forbidden: unauthorized client scope.' });
    return;
  }
  const scopeClients = clientId ? [clientId] : authorizedIds;
  const ph = scopeClients.map(() => '?').join(',');

  const where: string[] = [
    'c.organization_id = ?',
    `c.client_id IN (${ph})`,
    "c.case_status = 'Ready to Assign'",
    "c.settlement_status != 'FULLY_SETTLED'",
    'c.is_locked = 0',
    'c.current_owner_id IS NULL',
    "NOT EXISTS (SELECT 1 FROM case_release_requests rr WHERE rr.case_id = c.id AND rr.status = 'PENDING')",
  ];
  const params: (string | number)[] = [user.organization_id, ...scopeClients];

  const city = String(req.query.city || '').trim();
  if (city) {
    where.push('c.city = ?');
    params.push(city);
  }
  const bucket = String(req.query.bucket || '').trim();
  if (bucket) {
    where.push('c.bucket = ?');
    params.push(bucket);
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

  const rows = db
    .prepare(
      `SELECT c.id, c.client_id, cl.name AS client_name, c.agreement_id, c.customer_name,
              c.city, c.bucket, c.principal_outstanding_paise, c.emi_amount_paise,
              rh.previous_owner_id, prev_u.name AS previous_executive_name,
              rh.release_reason, rh.released_at AS release_approved_at,
              (SELECT oh.assigned_at FROM case_ownership_history oh
               WHERE oh.case_id = c.id ORDER BY oh.id DESC LIMIT 1) AS previous_assignment_date
       FROM cases c
       JOIN clients cl ON cl.id = c.client_id
       LEFT JOIN case_release_history rh ON rh.id = (
         SELECT MAX(rh2.id) FROM case_release_history rh2 WHERE rh2.case_id = c.id
       )
       LEFT JOIN users prev_u ON prev_u.id = rh.previous_owner_id
       WHERE ${where.join(' AND ')}
       ORDER BY COALESCE(rh.released_at, c.updated_at) ASC`
    )
    .all(...params) as Array<Record<string, unknown>>;

  const releaseReasonFilter = String(req.query.releaseReason || '').trim();
  const prevExecId = req.query.previousOwnerId ? Number(req.query.previousOwnerId) : null;
  const dateFrom = String(req.query.dateFrom || '').trim();
  const dateTo = String(req.query.dateTo || '').trim();

  const enriched = rows
    .map((r): Record<string, unknown> => {
      const refDate = r.release_approved_at ? String(r.release_approved_at) : nowUtcIso();
      const daysInPool = Math.max(
        0,
        Math.floor((Date.now() - new Date(refDate).getTime()) / 86_400_000)
      );
      return { ...r, days_in_ready_to_assign: daysInPool };
    })
    .filter((r) => {
      if (releaseReasonFilter && r.release_reason !== releaseReasonFilter) return false;
      if (prevExecId && Number(r.previous_owner_id) !== prevExecId) return false;
      const relIso = r.release_approved_at ? String(r.release_approved_at) : '';
      if (dateFrom && (!relIso || relIso < `${dateFrom}T00:00:00.000Z`)) return false;
      if (dateTo && (!relIso || relIso > `${dateTo}T23:59:59.999Z`)) return false;
      return true;
    });

  const buckets = Array.from(new Set(rows.map((r) => String(r.bucket || '')).filter(Boolean))).sort();
  const cities = Array.from(new Set(rows.map((r) => String(r.city || '')).filter(Boolean))).sort();
  const reasons = Array.from(
    new Set(rows.map((r) => String(r.release_reason || '')).filter(Boolean))
  ).sort();
  const prevExecMap = new Map<number, string>();
  for (const r of rows) {
    if (r.previous_owner_id && r.previous_executive_name) {
      prevExecMap.set(Number(r.previous_owner_id), String(r.previous_executive_name));
    }
  }
  const previousExecutives = Array.from(prevExecMap.entries())
    .map(([id, name]) => ({ id, name }))
    .sort((a, b) => a.name.localeCompare(b.name));

  res.json({
    rows: enriched,
    totalPosPaise: enriched.reduce((a, b) => a + Number((b as Record<string, unknown>).principal_outstanding_paise || 0), 0),
    facets: { buckets, cities, reasons, previousExecutives },
  });
});
