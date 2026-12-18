import crypto from 'node:crypto';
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

export const transfersRouter = Router();
transfersRouter.use(requireAuth);

// List transfer requests (Management sees all authorized; Employee sees outgoing or incoming)
transfersRouter.get('/', (req: AuthedRequest, res) => {
  const user = req.user!;
  const authorizedIds = getAuthorizedClientIds(user);
  if (authorizedIds.length === 0) {
    res.json({ transfers: [] });
    return;
  }

  const clientId = req.query.clientId ? Number(req.query.clientId) : null;
  if (clientId && !userCanAccessClient(user, clientId)) {
    res.status(403).json({ error: 'Forbidden: unauthorized client scope.' });
    return;
  }
  const scopeClients = clientId ? [clientId] : authorizedIds;
  const ph = scopeClients.map(() => '?').join(',');

  const where: string[] = ['tr.organization_id = ?', `tr.client_id IN (${ph})`];
  const params: (string | number)[] = [user.organization_id, ...scopeClients];

  if (user.role_code === 'EMPLOYEE') {
    where.push('(tr.requesting_employee_id = ? OR tr.receiving_employee_id = ?)');
    params.push(user.id, user.id);
  }

  const rows = db
    .prepare(
      `SELECT tr.*, cl.name AS client_name,
              req_u.name AS requesting_employee_name,
              rec_u.name AS receiving_employee_name
       FROM case_transfer_requests tr
       JOIN clients cl ON cl.id = tr.client_id
       JOIN users req_u ON req_u.id = tr.requesting_employee_id
       JOIN users rec_u ON rec_u.id = tr.receiving_employee_id
       WHERE ${where.join(' AND ')}
       ORDER BY tr.id DESC
       LIMIT 100`
    )
    .all(...params) as Array<Record<string, unknown>>;

  const itemsStmt = db.prepare(
    `SELECT c.id, c.agreement_id, c.customer_name, c.city, c.bucket, c.principal_outstanding_paise
     FROM case_transfer_request_items tri
     JOIN cases c ON c.id = tri.case_id
     WHERE tri.transfer_request_id = ?`
  );

  const transfers = rows.map((r) => ({
    ...r,
    cases: itemsStmt.all(Number(r.id)),
  }));

  res.json({ transfers });
});

// Employee creates an atomic multi-case transfer request to another active authorized employee
transfersRouter.post('/', (req: AuthedRequest, res) => {
  const user = req.user!;
  const caseIds: number[] = Array.isArray(req.body?.caseIds)
    ? req.body.caseIds.map(Number).filter(Boolean)
    : [];
  const receivingEmployeeId = Number(req.body?.receivingEmployeeId);
  const reason = String(req.body?.reason || '').trim();

  if (caseIds.length === 0 || !receivingEmployeeId || !reason) {
    res.status(400).json({
      error: 'Select at least one active case, receiving executive, and transfer reason.',
    });
    return;
  }
  if (receivingEmployeeId === user.id) {
    res.status(400).json({ error: 'Cannot request transfer to yourself.' });
    return;
  }

  const now = nowUtcIso();
  try {
    const result = withTransaction(() => {
      const receiver = db
        .prepare("SELECT id, name, role_code, is_active FROM users WHERE id = ? AND organization_id = ?")
        .get(receivingEmployeeId, user.organization_id) as
        | { id: number; name: string; role_code: string; is_active: number }
        | undefined;
      if (!receiver || !receiver.is_active || receiver.role_code !== 'EMPLOYEE') {
        throw new Error('Receiving executive is inactive or invalid.');
      }

      const firstCase = db
        .prepare('SELECT client_id FROM cases WHERE id = ? AND organization_id = ?')
        .get(caseIds[0], user.organization_id) as { client_id: number } | undefined;
      if (!firstCase) throw new Error('Case not found.');
      const clientId = firstCase.client_id;

      if (!userCanAccessClient(user, clientId)) {
        throw new Error('Unauthorized client access.');
      }

      const recPerm = db
        .prepare('SELECT can_view FROM user_client_permissions WHERE user_id = ? AND client_id = ?')
        .get(receivingEmployeeId, clientId) as { can_view: number } | undefined;
      if (!recPerm || !recPerm.can_view) {
        throw new Error(`${receiver.name} is not authorized for this client.`);
      }

      for (const cid of caseIds) {
        const c = db
          .prepare('SELECT * FROM cases WHERE id = ? AND organization_id = ?')
          .get(cid, user.organization_id) as Record<string, unknown> | undefined;
        if (!c) throw new Error(`Case #${cid} not found.`);
        if (Number(c.client_id) !== clientId) {
          throw new Error('All cases in a transfer batch must belong to the same client.');
        }
        if (user.role_code === 'EMPLOYEE' && Number(c.current_owner_id) !== user.id) {
          throw new Error(`You do not currently own ${c.agreement_id}.`);
        }
        if (c.case_status !== 'Active') {
          throw new Error(`Case ${c.agreement_id} is "${c.case_status}" and cannot be transferred.`);
        }
      }

      const batchRef = `TRF-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
      const info = db
        .prepare(
          `INSERT INTO case_transfer_requests (
            organization_id, client_id, batch_ref, requesting_employee_id, receiving_employee_id,
            status, reason, requested_at
          ) VALUES (?, ?, ?, ?, ?, 'PENDING_ACCEPTANCE', ?, ?)`
        )
        .run(user.organization_id, clientId, batchRef, user.id, receivingEmployeeId, reason, now);

      const transferId = Number(info.lastInsertRowid);
      const insertItem = db.prepare(
        'INSERT INTO case_transfer_request_items (transfer_request_id, case_id) VALUES (?, ?)'
      );
      for (const cid of caseIds) {
        insertItem.run(transferId, cid);
      }

      auditFromReq(req, {
        clientId,
        action: 'TRANSFER_REQUESTED',
        entityType: 'case_transfer_request',
        entityId: transferId,
        after: { batchRef, receivingEmployeeId, caseCount: caseIds.length, reason },
      });

      return { transferId, batchRef };
    });

    res.status(201).json({ ok: true, ...result });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Transfer request failed.' });
  }
});

// Recipient accepts or rejects incoming transfer request
transfersRouter.post('/:id/respond', (req: AuthedRequest, res) => {
  const transferId = Number(req.params.id);
  const decision = String(req.body?.decision || '').toUpperCase();
  if (decision !== 'ACCEPT' && decision !== 'REJECT') {
    res.status(400).json({ error: 'Decision must be ACCEPT or REJECT.' });
    return;
  }

  const user = req.user!;
  const now = nowUtcIso();

  try {
    withTransaction(() => {
      const tr = db
        .prepare('SELECT * FROM case_transfer_requests WHERE id = ? AND organization_id = ?')
        .get(transferId, user.organization_id) as Record<string, unknown> | undefined;
      if (!tr) throw new Error('Transfer request not found.');
      if (Number(tr.receiving_employee_id) !== user.id && user.role_code !== 'MANAGEMENT') {
        throw new Error('Only the receiving executive can respond to this transfer request.');
      }
      if (tr.status !== 'PENDING_ACCEPTANCE') {
        throw new Error(`Transfer request is already "${tr.status}".`);
      }

      const nextStatus = decision === 'ACCEPT' ? 'ACCEPTED' : 'REJECTED';
      db.prepare(
        'UPDATE case_transfer_requests SET status = ?, accepted_at = ? WHERE id = ?'
      ).run(nextStatus, now, transferId);

      auditFromReq(req, {
        clientId: Number(tr.client_id),
        action: `TRANSFER_RECIPIENT_${decision}`,
        entityType: 'case_transfer_request',
        entityId: transferId,
      });
    });

    res.json({ ok: true });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to respond to transfer.' });
  }
});

// Requester (or Management) cancels an uncompleted transfer request
transfersRouter.post('/:id/cancel', (req: AuthedRequest, res) => {
  const transferId = Number(req.params.id);
  const user = req.user!;

  try {
    withTransaction(() => {
      const tr = db
        .prepare('SELECT * FROM case_transfer_requests WHERE id = ? AND organization_id = ?')
        .get(transferId, user.organization_id) as Record<string, unknown> | undefined;
      if (!tr) throw new Error('Transfer request not found.');
      if (user.role_code !== 'MANAGEMENT' && Number(tr.requesting_employee_id) !== user.id) {
        throw new Error('Only the requesting executive or Management can cancel this transfer request.');
      }
      if (!['PENDING_ACCEPTANCE', 'ACCEPTED'].includes(String(tr.status))) {
        throw new Error(`Transfer request is "${tr.status}" and cannot be cancelled.`);
      }

      db.prepare("UPDATE case_transfer_requests SET status = 'CANCELLED' WHERE id = ?").run(transferId);

      auditFromReq(req, {
        clientId: Number(tr.client_id),
        action: 'TRANSFER_CANCELLED',
        entityType: 'case_transfer_request',
        entityId: transferId,
      });
    });

    res.json({ ok: true });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to cancel transfer.' });
  }
});

function verifyExecutiveCapacityForTransfer(
  orgId: number,
  targetUserId: number,
  addedCount: number,
  addedPosPaise: number,
  overrideCapacity: boolean
): void {
  if (overrideCapacity) return;
  const cap = db
    .prepare('SELECT max_active_cases, max_active_pos_paise FROM executive_capacity_settings WHERE user_id = ?')
    .get(targetUserId) as { max_active_cases: number; max_active_pos_paise: number } | undefined;
  const maxCases = cap?.max_active_cases ?? 250;
  const maxPos = cap?.max_active_pos_paise ?? 2500000000;

  const cur = db
    .prepare(
      `SELECT COUNT(*) AS cnt, COALESCE(SUM(principal_outstanding_paise), 0) AS pos
       FROM cases
       WHERE organization_id = ? AND current_owner_id = ? AND case_status IN ('Active', 'Release Requested')`
    )
    .get(orgId, targetUserId) as { cnt: number; pos: number };

  if (cur.cnt + addedCount > maxCases) {
    throw new Error(
      `Target executive case capacity exceeded (${cur.cnt} + ${addedCount} > ${maxCases}). Enable capacity override if authorized.`
    );
  }
  if (cur.pos + addedPosPaise > maxPos) {
    throw new Error(
      `Target executive POS capacity exceeded. Enable capacity override if authorized.`
    );
  }
}

// Management approves an accepted transfer (or rejects it) and atomically switches ownership
transfersRouter.post('/:id/approve', requireRole('MANAGEMENT'), (req: AuthedRequest, res) => {
  const transferId = Number(req.params.id);
  const decision = String(req.body?.decision || 'APPROVE').toUpperCase();
  const overrideCapacity = Boolean(req.body?.overrideCapacity);
  const orgId = req.user!.organization_id;
  const now = nowUtcIso();

  try {
    withTransaction(() => {
      const tr = db
        .prepare('SELECT * FROM case_transfer_requests WHERE id = ? AND organization_id = ?')
        .get(transferId, orgId) as Record<string, unknown> | undefined;
      if (!tr) throw new Error('Transfer request not found.');

      if (decision === 'REJECT') {
        if (tr.status === 'COMPLETED') throw new Error('Completed transfer cannot be rejected.');
        db.prepare('UPDATE case_transfer_requests SET status = ? WHERE id = ?').run('REJECTED', transferId);
        auditFromReq(req, {
          clientId: Number(tr.client_id),
          action: 'TRANSFER_MANAGEMENT_REJECTED',
          entityType: 'case_transfer_request',
          entityId: transferId,
        });
        return;
      }

      if (tr.status !== 'ACCEPTED') {
        throw new Error('Recipient acceptance is required before management approves employee transfer.');
      }

      const items = db
        .prepare('SELECT case_id FROM case_transfer_request_items WHERE transfer_request_id = ?')
        .all(transferId) as { case_id: number }[];

      const newOwnerId = Number(tr.receiving_employee_id);
      const clientId = Number(tr.client_id);
      let addedPos = 0;

      const caseRecords: Array<Record<string, unknown>> = [];
      for (const item of items) {
        const c = db
          .prepare('SELECT * FROM cases WHERE id = ? AND organization_id = ?')
          .get(item.case_id, orgId) as Record<string, unknown> | undefined;
        if (!c || c.case_status !== 'Active') {
          throw new Error(`Case #${item.case_id} is no longer Active; atomic transfer aborted.`);
        }
        addedPos += Number(c.principal_outstanding_paise || 0);
        caseRecords.push(c);
      }

      verifyExecutiveCapacityForTransfer(orgId, newOwnerId, caseRecords.length, addedPos, overrideCapacity);

      for (const c of caseRecords) {
        const caseId = Number(c.id);
        db.prepare(
          `UPDATE case_ownership_history SET released_at = ?, release_reference = ?
           WHERE case_id = ? AND released_at IS NULL`
        ).run(now, String(tr.batch_ref), caseId);

        db.prepare(
          `INSERT INTO case_ownership_history (
            organization_id, client_id, case_id, owner_id, assigned_at, released_at,
            assignment_type, assigned_by, transfer_reference, created_at
          ) VALUES (?, ?, ?, ?, ?, NULL, 'EMPLOYEE_TRANSFER', ?, ?, ?)`
        ).run(
          orgId,
          clientId,
          caseId,
          newOwnerId,
          now,
          req.user!.id,
          String(tr.batch_ref),
          now
        );

        db.prepare(
          `UPDATE cases SET current_owner_id = ?, version = version + 1, updated_at = ? WHERE id = ?`
        ).run(newOwnerId, now, caseId);
      }

      db.prepare(
        `UPDATE case_transfer_requests
         SET status = 'COMPLETED', approved_at = ?, final_ownership_at = ?
         WHERE id = ?`
      ).run(now, now, transferId);

      auditFromReq(req, {
        clientId,
        action: 'TRANSFER_COMPLETED',
        entityType: 'case_transfer_request',
        entityId: transferId,
        after: { newOwnerId, caseCount: items.length, overrideCapacity },
      });
    });

    res.json({ ok: true });
  } catch (err) {
    res.status(409).json({ error: err instanceof Error ? err.message : 'Transfer approval failed.' });
  }
});

// Management direct reassignment without recipient acceptance
transfersRouter.post('/direct-reassign', requireRole('MANAGEMENT'), (req: AuthedRequest, res) => {
  const caseIds: number[] = Array.isArray(req.body?.caseIds)
    ? req.body.caseIds.map(Number).filter(Boolean)
    : [];
  const receivingEmployeeId = Number(req.body?.receivingEmployeeId);
  const reason = String(req.body?.reason || 'Management Direct Reassignment').trim();
  const overrideCapacity = Boolean(req.body?.overrideCapacity);

  if (caseIds.length === 0 || !receivingEmployeeId) {
    res.status(400).json({ error: 'Select cases and target executive.' });
    return;
  }

  const orgId = req.user!.organization_id;
  const now = nowUtcIso();

  try {
    withTransaction(() => {
      const target = db
        .prepare("SELECT id, name, role_code, is_active FROM users WHERE id = ? AND organization_id = ?")
        .get(receivingEmployeeId, orgId) as
        | { id: number; name: string; role_code: string; is_active: number }
        | undefined;
      if (!target || !target.is_active || target.role_code !== 'EMPLOYEE') {
        throw new Error('Target executive is invalid or inactive.');
      }

      let addedCount = 0;
      let addedPos = 0;
      const caseList: Array<Record<string, unknown>> = [];

      for (const cid of caseIds) {
        const c = db
          .prepare('SELECT * FROM cases WHERE id = ? AND organization_id = ?')
          .get(cid, orgId) as Record<string, unknown> | undefined;
        if (!c) throw new Error(`Case #${cid} not found.`);
        if (
          c.settlement_status === 'FULLY_SETTLED' ||
          c.case_status === 'Closed Settled' ||
          c.case_status === 'Rollback Assigned' ||
          c.case_status === 'Rollback Closed' ||
          Number(c.is_locked) === 1 ||
          c.case_status === 'Release Requested'
        ) {
          throw new Error(`Case ${c.agreement_id} is "${c.case_status}" and locked against reassignment.`);
        }

        const clientId = Number(c.client_id);
        const perm = db
          .prepare('SELECT can_view FROM user_client_permissions WHERE user_id = ? AND client_id = ?')
          .get(receivingEmployeeId, clientId) as { can_view: number } | undefined;
        if (!perm || !perm.can_view) {
          throw new Error(`${target.name} is not authorized for client of ${c.agreement_id}.`);
        }

        if (Number(c.current_owner_id) !== receivingEmployeeId) {
          addedCount += 1;
          addedPos += Number(c.principal_outstanding_paise || 0);
        }
        caseList.push(c);
      }

      verifyExecutiveCapacityForTransfer(orgId, receivingEmployeeId, addedCount, addedPos, overrideCapacity);

      const ref = `MGT-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
      for (const c of caseList) {
        const cid = Number(c.id);
        const clientId = Number(c.client_id);
        if (c.current_owner_id !== null) {
          db.prepare(
            `UPDATE case_ownership_history SET released_at = ?, release_reference = ?
             WHERE case_id = ? AND released_at IS NULL`
          ).run(now, ref, cid);
        }

        db.prepare(
          `INSERT INTO case_ownership_history (
            organization_id, client_id, case_id, owner_id, assigned_at, released_at,
            assignment_type, assigned_by, transfer_reference, created_at
          ) VALUES (?, ?, ?, ?, ?, NULL, 'MANAGEMENT_DIRECT_REASSIGN', ?, ?, ?)`
        ).run(orgId, clientId, cid, receivingEmployeeId, now, req.user!.id, ref, now);

        db.prepare(
          `UPDATE cases SET current_owner_id = ?, case_status = 'Active', version = version + 1, updated_at = ?
           WHERE id = ?`
        ).run(receivingEmployeeId, now, cid);

        if (c.case_status !== 'Active') {
          db.prepare(
            `INSERT INTO case_status_history (organization_id, client_id, case_id, old_status, new_status, changed_by, reason, created_at)
             VALUES (?, ?, ?, ?, 'Active', ?, ?, ?)`
          ).run(orgId, clientId, cid, String(c.case_status), req.user!.id, reason, now);
        }
      }

      auditFromReq(req, {
        clientId: caseList[0] ? Number(caseList[0].client_id) : null,
        action: 'MANAGEMENT_DIRECT_REASSIGN',
        entityType: 'case',
        after: { receivingEmployeeId, caseIds, reason, overrideCapacity },
      });
    });

    res.json({ ok: true });
  } catch (err) {
    res.status(409).json({ error: err instanceof Error ? err.message : 'Direct reassignment failed.' });
  }
});
