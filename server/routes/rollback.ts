import { Router } from 'express';
import { db, nowUtcIso, withTransaction } from '../db.ts';
import {
  getAuthorizedClientIds,
  requireAuth,
  requireRole,
  userCanAccessClient,
} from '../security.ts';
import type { AuthedRequest } from '../security.ts';
import { auditFromReq } from '../audit.ts';

export const rollbackRouter = Router();
rollbackRouter.use(requireAuth);

rollbackRouter.get('/', (req: AuthedRequest, res) => {
  const user = req.user!;
  const authorizedIds = getAuthorizedClientIds(user);
  if (authorizedIds.length === 0) {
    res.json({ rollbacks: [] });
    return;
  }

  const clientId = req.query.clientId ? Number(req.query.clientId) : null;
  if (clientId && !userCanAccessClient(user, clientId)) {
    res.status(403).json({ error: 'Forbidden: unauthorized client scope.' });
    return;
  }
  const scopeClients = clientId ? [clientId] : authorizedIds;
  const ph = scopeClients.map(() => '?').join(',');

  const where: string[] = ['rc.organization_id = ?', `rc.client_id IN (${ph})`];
  const params: (string | number)[] = [user.organization_id, ...scopeClients];

  if (user.role_code === 'EMPLOYEE') {
    where.push('rc.rollback_owner_id = ?');
    params.push(user.id);
  }

  const rows = db
    .prepare(
      `SELECT rc.*, c.agreement_id, c.customer_name, c.city, c.bucket, c.principal_outstanding_paise,
              c.case_status, c.settlement_status, c.settlement_discrepancy_flag,
              cl.name AS client_name,
              orig_u.name AS original_owner_name,
              rb_u.name AS rollback_owner_name,
              (SELECT COALESCE(SUM(pt.amount_paise), 0) FROM payment_transactions pt
               WHERE pt.case_id = c.id AND pt.decision = 'PAID') AS original_paid_amount_paise,
              (SELECT COALESCE(SUM(pt.amount_paise), 0) FROM payment_transactions pt
               WHERE pt.case_id = c.id AND pt.decision = 'REVERSED') AS reversed_amount_paise,
              (SELECT GROUP_CONCAT(DISTINCT pt.payment_type) FROM payment_transactions pt
               WHERE pt.case_id = c.id AND pt.decision IN ('PAID', 'REVERSED')) AS original_payment_types
       FROM rollback_cases rc
       JOIN cases c ON c.id = rc.case_id
       JOIN clients cl ON cl.id = rc.client_id
       LEFT JOIN users orig_u ON orig_u.id = rc.original_owner_id
       LEFT JOIN users rb_u ON rb_u.id = rc.rollback_owner_id
       WHERE ${where.join(' AND ')}
       ORDER BY rc.id DESC`
    )
    .all(...params);

  res.json({ rollbacks: rows });
});

rollbackRouter.get('/eligible-cases', requireRole('MANAGEMENT'), (req: AuthedRequest, res) => {
  const user = req.user!;
  const authorizedIds = getAuthorizedClientIds(user);
  if (authorizedIds.length === 0) {
    res.json({ cases: [] });
    return;
  }
  const clientId = req.query.clientId ? Number(req.query.clientId) : null;
  const scopeClients = clientId ? [clientId] : authorizedIds;
  const ph = scopeClients.map(() => '?').join(',');

  const rows = db
    .prepare(
      `SELECT c.id, c.agreement_id, c.customer_name, c.city, c.bucket,
              c.principal_outstanding_paise, cl.name AS client_name,
              u.name AS original_owner_name
       FROM cases c
       JOIN clients cl ON cl.id = c.client_id
       LEFT JOIN users u ON u.id = c.current_owner_id
       WHERE c.organization_id = ? AND c.client_id IN (${ph})
         AND (c.case_status = 'Closed Settled' OR c.settlement_status = 'FULLY_SETTLED')
         AND NOT EXISTS (SELECT 1 FROM rollback_cases rc WHERE rc.case_id = c.id AND rc.rollback_status != 'CLOSED')
       ORDER BY c.updated_at DESC
       LIMIT 100`
    )
    .all(user.organization_id, ...scopeClients);

  res.json({ cases: rows });
});

rollbackRouter.post('/assign', requireRole('MANAGEMENT'), (req: AuthedRequest, res) => {
  const caseId = Number(req.body?.caseId);
  const rollbackExecutiveId = Number(req.body?.rollbackExecutiveId);
  const remarks = String(req.body?.remarks || '').trim();

  if (!caseId || !rollbackExecutiveId || !remarks) {
    res.status(400).json({ error: 'Case, rollback executive, and remarks are required.' });
    return;
  }

  const orgId = req.user!.organization_id;
  const now = nowUtcIso();

  try {
    const rollbackId = withTransaction(() => {
      const c = db
        .prepare('SELECT * FROM cases WHERE id = ? AND organization_id = ?')
        .get(caseId, orgId) as Record<string, unknown> | undefined;
      if (!c) throw new Error('Case not found.');
      if (c.case_status !== 'Closed Settled' && c.settlement_status !== 'FULLY_SETTLED') {
        throw new Error('Only confirmed settled (Closed Settled) cases can enter the Rollback exception workflow.');
      }

      const exec = db
        .prepare("SELECT id, name FROM users WHERE id = ? AND organization_id = ? AND role_code = 'EMPLOYEE' AND is_active = 1")
        .get(rollbackExecutiveId, orgId) as { id: number; name: string } | undefined;
      if (!exec) throw new Error('Valid active rollback executive not found.');

      const origOwner =
        (c.current_owner_id ? Number(c.current_owner_id) : null) ??
        (
          db
            .prepare('SELECT owner_id FROM case_ownership_history WHERE case_id = ? ORDER BY id DESC LIMIT 1')
            .get(caseId) as { owner_id: number } | undefined
        )?.owner_id ??
        null;

      const info = db
        .prepare(
          `INSERT INTO rollback_cases (
            organization_id, client_id, case_id, original_owner_id, rollback_owner_id,
            rollback_status, remarks, assigned_at, created_at
          ) VALUES (?, ?, ?, ?, ?, 'ASSIGNED', ?, ?, ?)`
        )
        .run(orgId, Number(c.client_id), caseId, origOwner, rollbackExecutiveId, remarks, now, now);

      const rbId = Number(info.lastInsertRowid);

      db.prepare(
        `INSERT INTO rollback_assignments (rollback_case_id, executive_id, assigned_by, assigned_at)
         VALUES (?, ?, ?, ?)`
      ).run(rbId, rollbackExecutiveId, req.user!.id, now);

      db.prepare(
        `INSERT INTO rollback_history (rollback_case_id, action, actor_id, remarks, created_at)
         VALUES (?, 'ROLLBACK_ASSIGNED', ?, ?, ?)`
      ).run(rbId, req.user!.id, remarks, now);

      // Update case status to Rollback Assigned without altering payment_transactions attribution!
      db.prepare(
        `UPDATE cases SET case_status = 'Rollback Assigned', is_locked = 1, version = version + 1, updated_at = ?
         WHERE id = ?`
      ).run(now, caseId);

      db.prepare(
        `INSERT INTO case_status_history (organization_id, client_id, case_id, old_status, new_status, changed_by, reason, created_at)
         VALUES (?, ?, ?, ?, 'Rollback Assigned', ?, ?, ?)`
      ).run(orgId, Number(c.client_id), caseId, String(c.case_status), req.user!.id, `Rollback #${rbId}: ${remarks}`, now);

      auditFromReq(req, {
        clientId: Number(c.client_id),
        action: 'ROLLBACK_ASSIGNED',
        entityType: 'rollback_case',
        entityId: rbId,
        after: { caseId, rollbackExecutiveId, originalOwnerId: origOwner, remarks },
      });

      return rbId;
    });

    res.status(201).json({ ok: true, rollbackId });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Rollback assignment failed.' });
  }
});

rollbackRouter.post('/:id/close', requireRole('MANAGEMENT'), (req: AuthedRequest, res) => {
  const rbId = Number(req.params.id);
  const remarks = String(req.body?.remarks || 'Rollback closed by Management').trim();
  const orgId = req.user!.organization_id;
  const now = nowUtcIso();

  try {
    withTransaction(() => {
      const rc = db
        .prepare('SELECT * FROM rollback_cases WHERE id = ? AND organization_id = ?')
        .get(rbId, orgId) as Record<string, unknown> | undefined;
      if (!rc) throw new Error('Rollback record not found.');
      if (rc.rollback_status === 'CLOSED') throw new Error('Rollback case is already closed.');

      db.prepare(
        `UPDATE rollback_cases SET rollback_status = 'CLOSED', closed_at = ?, remarks = ? WHERE id = ?`
      ).run(now, remarks, rbId);

      db.prepare(
        `INSERT INTO rollback_history (rollback_case_id, action, actor_id, remarks, created_at)
         VALUES (?, 'ROLLBACK_CLOSED', ?, ?, ?)`
      ).run(rbId, req.user!.id, remarks, now);

      const caseRow = db
        .prepare('SELECT case_status FROM cases WHERE id = ?')
        .get(Number(rc.case_id)) as { case_status: string } | undefined;

      db.prepare(
        `UPDATE cases SET case_status = 'Rollback Closed', version = version + 1, updated_at = ? WHERE id = ?`
      ).run(now, Number(rc.case_id));

      db.prepare(
        `INSERT INTO case_status_history (organization_id, client_id, case_id, old_status, new_status, changed_by, reason, created_at)
         VALUES (?, ?, ?, ?, 'Rollback Closed', ?, ?, ?)`
      ).run(orgId, Number(rc.client_id), Number(rc.case_id), caseRow?.case_status ?? 'Rollback Assigned', req.user!.id, remarks, now);

      auditFromReq(req, {
        clientId: Number(rc.client_id),
        action: 'ROLLBACK_CLOSED',
        entityType: 'rollback_case',
        entityId: rbId,
        after: { remarks },
      });
    });

    res.json({ ok: true });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to close rollback.' });
  }
});
