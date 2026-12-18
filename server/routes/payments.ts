import crypto from 'node:crypto';
import { Router } from 'express';
import multer from 'multer';
import * as XLSX from 'xlsx';
import { db, nowUtcIso, parseAmountToPaise, withTransaction } from '../db.ts';
import {
  getAuthorizedClientIds,
  requireAuth,
  requireRole,
  userCanAccessClient,
} from '../security.ts';
import type { AuthedRequest } from '../security.ts';
import { auditFromReq } from '../audit.ts';
import {
  parsePaymentTimestampUtc,
  resolveOwnershipAtTimestamp,
} from '../services/paymentAttribution.ts';

export const paymentsRouter = Router();
paymentsRouter.use(requireAuth);

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 15 * 1024 * 1024 },
});

paymentsRouter.get('/template.csv', (_req, res) => {
  const csv = [
    'Agreement ID,Source Reference,Amount,Payment Type,Actual Payment Date,Actual Payment Time',
    'AGR187329800,TXN-DAC-9001,12500.00,DAC,2026-12-10,14:30:00',
    'AGR187329801,TXN-ECS-9002,8400.00,ECS,2026-12-11,09:15:00',
    'AGR187329802,TXN-SPL-9003,25000.00,SPECIAL,2026-12-12,16:45:00',
  ].join('\n');
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename="payment_upload_template.csv"');
  res.send(csv);
});

paymentsRouter.get('/', (req: AuthedRequest, res) => {
  const user = req.user!;
  const authorizedIds = getAuthorizedClientIds(user);
  if (authorizedIds.length === 0) {
    res.json({
      transactions: [],
      totals: {
        dacPaidPaise: 0,
        ecsPaidPaise: 0,
        specialPaidPaise: 0,
        pendingReviewCount: 0,
        unpaidCount: 0,
        reversedCount: 0,
        exceptionCount: 0,
      },
      batches: [],
    });
    return;
  }

  const clientId = req.query.clientId ? Number(req.query.clientId) : null;
  if (clientId && !userCanAccessClient(user, clientId)) {
    res.status(403).json({ error: 'Forbidden: unauthorized client scope.' });
    return;
  }
  const scopeClients = clientId ? [clientId] : authorizedIds;
  const ph = scopeClients.map(() => '?').join(',');

  const where: string[] = ['pt.organization_id = ?', `pt.client_id IN (${ph})`];
  const params: (string | number)[] = [user.organization_id, ...scopeClients];

  if (user.role_code === 'EMPLOYEE') {
    where.push('pt.attributed_owner_id = ?');
    params.push(user.id);
  }

  const paymentType = String(req.query.paymentType || '').trim();
  if (paymentType) {
    where.push('pt.payment_type = ?');
    params.push(paymentType);
  }

  const decision = String(req.query.decision || '').trim();
  if (decision) {
    where.push('pt.decision = ?');
    params.push(decision);
  }

  const attrStatus = String(req.query.attributionStatus || '').trim();
  if (attrStatus) {
    where.push('pt.attribution_status = ?');
    params.push(attrStatus);
  }

  const search = String(req.query.search || '').trim();
  if (search) {
    where.push('(pt.agreement_id LIKE ? OR pt.source_reference LIKE ? OR c.customer_name LIKE ?)');
    const q = `%${search}%`;
    params.push(q, q, q);
  }

  const transactions = db
    .prepare(
      `SELECT pt.*, cl.name AS client_name, c.customer_name, c.city, c.bucket,
              c.principal_outstanding_paise, c.case_status, c.settlement_status,
              owner.name AS attributed_owner_name,
              dm.name AS decision_maker_name
       FROM payment_transactions pt
       JOIN clients cl ON cl.id = pt.client_id
       JOIN cases c ON c.id = pt.case_id
       LEFT JOIN users owner ON owner.id = pt.attributed_owner_id
       LEFT JOIN users dm ON dm.id = pt.decision_maker_id
       WHERE ${where.join(' AND ')}
       ORDER BY pt.actual_payment_at DESC, pt.id DESC
       LIMIT 300`
    )
    .all(...params);

  // Compute strict DAC / ECS / SPECIAL aggregates under scope
  const aggWhere: string[] = ['organization_id = ?', `client_id IN (${ph})`];
  const aggParams: (string | number)[] = [user.organization_id, ...scopeClients];
  if (user.role_code === 'EMPLOYEE') {
    aggWhere.push('attributed_owner_id = ?');
    aggParams.push(user.id);
  }

  const totals = db
    .prepare(
      `SELECT
         COALESCE(SUM(CASE WHEN decision = 'PAID' AND payment_type = 'DAC' THEN amount_paise ELSE 0 END), 0) AS dacPaidPaise,
         COALESCE(SUM(CASE WHEN decision = 'PAID' AND payment_type = 'ECS' THEN amount_paise ELSE 0 END), 0) AS ecsPaidPaise,
         COALESCE(SUM(CASE WHEN decision = 'PAID' AND payment_type = 'SPECIAL' THEN amount_paise ELSE 0 END), 0) AS specialPaidPaise,
         SUM(CASE WHEN decision = 'PENDING_REVIEW' THEN 1 ELSE 0 END) AS pendingReviewCount,
         SUM(CASE WHEN decision = 'UNPAID' THEN 1 ELSE 0 END) AS unpaidCount,
         SUM(CASE WHEN decision = 'REVERSED' THEN 1 ELSE 0 END) AS reversedCount,
         SUM(CASE WHEN attribution_status != 'ATTRIBUTED' THEN 1 ELSE 0 END) AS exceptionCount
       FROM payment_transactions
       WHERE ${aggWhere.join(' AND ')}`
    )
    .get(...aggParams);

  const batches =
    user.role_code === 'MANAGEMENT'
      ? db
          .prepare(
            `SELECT pb.*, cl.name AS client_name, u.name AS uploaded_by_name
             FROM payment_upload_batches pb
             JOIN clients cl ON cl.id = pb.client_id
             JOIN users u ON u.id = pb.uploaded_by
             WHERE pb.organization_id = ? AND pb.client_id IN (${ph})
             ORDER BY pb.id DESC LIMIT 20`
          )
          .all(user.organization_id, ...scopeClients)
      : [];

  res.json({ transactions, totals, batches });
});

paymentsRouter.post('/upload', requireRole('MANAGEMENT'), upload.single('file'), (req: AuthedRequest, res) => {
  const clientId = Number(req.body?.clientId);
  if (!clientId || !userCanAccessClient(req.user!, clientId)) {
    res.status(400).json({ error: 'Valid authorized clientId is required.' });
    return;
  }
  if (!req.file) {
    res.status(400).json({ error: 'Upload a CSV, XLS, or XLSX payment sheet.' });
    return;
  }

  try {
    const wb = XLSX.read(req.file.buffer, { type: 'buffer' });
    const sheet = wb.Sheets[wb.SheetNames[0]];
    const rows = XLSX.utils.sheet_to_json<Record<string, unknown>>(sheet, { defval: '' });
    if (rows.length === 0) {
      res.status(400).json({ error: 'Payment sheet contains zero rows.' });
      return;
    }

    const orgId = req.user!.organization_id;
    const now = nowUtcIso();

    const summary = withTransaction(() => {
      const batchRes = db
        .prepare(
          `INSERT INTO payment_upload_batches (
            organization_id, client_id, file_name, uploaded_by, total_rows, valid_rows, error_rows, created_at
          ) VALUES (?, ?, ?, ?, ?, 0, 0, ?)`
        )
        .run(orgId, clientId, req.file!.originalname, req.user!.id, rows.length, now);
      const batchId = Number(batchRes.lastInsertRowid);

      let validRows = 0;
      let errorRows = 0;
      let exceptionRows = 0;
      const errors: Array<{ rowNumber: number; errorMessage: string }> = [];

      const insertErrStmt = db.prepare(
        `INSERT INTO payment_import_errors (upload_batch_id, row_number, raw_row_json, error_message)
         VALUES (?, ?, ?, ?)`
      );
      const insertTxStmt = db.prepare(
        `INSERT INTO payment_transactions (
          organization_id, client_id, case_id, agreement_id, source_reference,
          amount_paise, payment_type, actual_payment_at, decision,
          attributed_owner_id, ownership_history_id, attribution_status,
          upload_batch_id, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'PENDING_REVIEW', ?, ?, ?, ?, ?)`
      );
      const insertAttrStmt = db.prepare(
        `INSERT INTO payment_attributions (
          payment_transaction_id, attributed_owner_id, ownership_history_id, attribution_status, resolved_at
        ) VALUES (?, ?, ?, ?, ?)`
      );

      rows.forEach((raw, idx) => {
        const rowNum = idx + 2;
        const keys = Object.keys(raw);
        const getCol = (regex: RegExp) => {
          const k = keys.find((key) => regex.test(key));
          return k ? raw[k] : undefined;
        };

        const agreementId = String(getCol(/agreement|lan|account/i) ?? '').trim();
        const sourceRef = String(getCol(/source|ref|txn|transaction|utr|receipt/i) ?? '').trim();
        const amountRaw = getCol(/amount|amt|collection/i);
        const typeRaw = String(getCol(/type|mode|category/i) ?? '').trim().toUpperCase();
        const dateRaw = getCol(/date/i);
        const timeRaw = getCol(/time/i);

        const rowErrors: string[] = [];
        if (!agreementId) rowErrors.push('Missing Agreement ID');
        if (!sourceRef) rowErrors.push('Missing Source Reference');

        const amountPaise = parseAmountToPaise(amountRaw);
        if (amountPaise === null || amountPaise <= 0) {
          rowErrors.push(`Invalid positive amount "${String(amountRaw ?? '')}"`);
        }

        if (!['DAC', 'ECS', 'SPECIAL'].includes(typeRaw)) {
          rowErrors.push(`Invalid Payment Type "${typeRaw}" (must be DAC, ECS, or SPECIAL)`);
        }

        const actualPaymentAt = parsePaymentTimestampUtc(dateRaw, timeRaw);
        if (!actualPaymentAt) {
          rowErrors.push(
            `Invalid or missing Actual Payment Date/Time ("${String(dateRaw ?? '')}" / "${String(timeRaw ?? '')}")`
          );
        }

        const caseRow = agreementId
          ? (db
              .prepare(
                'SELECT id, settlement_status FROM cases WHERE organization_id = ? AND client_id = ? AND agreement_id = ?'
              )
              .get(orgId, clientId, agreementId) as { id: number; settlement_status: string } | undefined)
          : undefined;
        if (agreementId && !caseRow) {
          rowErrors.push(`Agreement ID "${agreementId}" not found for selected client`);
        }

        if (sourceRef) {
          const dup = db
            .prepare(
              'SELECT id FROM payment_transactions WHERE organization_id = ? AND client_id = ? AND source_reference = ?'
            )
            .get(orgId, clientId, sourceRef);
          if (dup) {
            rowErrors.push(`Duplicate Source Reference "${sourceRef}"`);
          }
        }

        if (rowErrors.length > 0) {
          errorRows += 1;
          const msg = rowErrors.join('; ');
          insertErrStmt.run(batchId, rowNum, JSON.stringify(raw), msg);
          errors.push({ rowNumber: rowNum, errorMessage: msg });
          return;
        }

        const attr = resolveOwnershipAtTimestamp(caseRow!.id, actualPaymentAt!);
        if (attr.attributionStatus !== 'ATTRIBUTED') {
          exceptionRows += 1;
        }

        const txInfo = insertTxStmt.run(
          orgId,
          clientId,
          caseRow!.id,
          agreementId,
          sourceRef,
          amountPaise!,
          typeRaw,
          actualPaymentAt!,
          attr.attributedOwnerId,
          attr.ownershipHistoryId,
          attr.attributionStatus,
          batchId,
          now
        );
        const txId = Number(txInfo.lastInsertRowid);
        insertAttrStmt.run(txId, attr.attributedOwnerId, attr.ownershipHistoryId, attr.attributionStatus, now);
        validRows += 1;
      });

      db.prepare('UPDATE payment_upload_batches SET valid_rows = ?, error_rows = ? WHERE id = ?').run(
        validRows,
        errorRows,
        batchId
      );

      auditFromReq(req, {
        clientId,
        action: 'PAYMENTS_UPLOADED',
        entityType: 'payment_upload_batch',
        entityId: batchId,
        after: { validRows, errorRows, exceptionRows },
      });

      return { batchId, totalRows: rows.length, validRows, errorRows, exceptionRows, errors: errors.slice(0, 40) };
    });

    res.status(201).json({ ok: true, ...summary });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Payment upload failed.' });
  }
});

paymentsRouter.get('/batches/:batchId/errors.csv', requireRole('MANAGEMENT'), (req: AuthedRequest, res) => {
  const batchId = Number(req.params.batchId);
  const batch = db
    .prepare('SELECT id FROM payment_upload_batches WHERE id = ? AND organization_id = ?')
    .get(batchId, req.user!.organization_id);
  if (!batch) {
    res.status(404).json({ error: 'Payment batch not found.' });
    return;
  }
  const rows = db
    .prepare('SELECT row_number, error_message, raw_row_json FROM payment_import_errors WHERE upload_batch_id = ? ORDER BY row_number ASC')
    .all(batchId) as Array<Record<string, unknown>>;

  const lines = ['Row Number,Error Message,Raw Data'];
  for (const r of rows) {
    const msg = String(r.error_message || '').replace(/"/g, '""');
    const raw = String(r.raw_row_json || '').replace(/"/g, '""');
    lines.push(`${r.row_number},"${msg}","${raw}"`);
  }

  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="payment_errors_${batchId}.csv"`);
  res.send(lines.join('\n'));
});

// Management Paid/Unpaid decision (strictly blocked for Employees)
paymentsRouter.post('/:id/decision', requireRole('MANAGEMENT'), (req: AuthedRequest, res) => {
  const txId = Number(req.params.id);
  const decision = String(req.body?.decision || '').toUpperCase();
  const remarks = String(req.body?.remarks || '').trim();
  if (decision !== 'PAID' && decision !== 'UNPAID') {
    res.status(400).json({ error: 'Decision must be PAID or UNPAID.' });
    return;
  }

  const orgId = req.user!.organization_id;
  const now = nowUtcIso();

  try {
    withTransaction(() => {
      const tx = db
        .prepare('SELECT * FROM payment_transactions WHERE id = ? AND organization_id = ?')
        .get(txId, orgId) as Record<string, unknown> | undefined;
      if (!tx) throw new Error('Payment transaction not found.');
      if (tx.decision === 'REVERSED') {
        throw new Error('Reversed transactions cannot be changed directly.');
      }

      const oldDecision = String(tx.decision);
      db.prepare(
        `UPDATE payment_transactions
         SET decision = ?, decision_maker_id = ?, decision_at = ?
         WHERE id = ?`
      ).run(decision, req.user!.id, now, txId);

      db.prepare(
        `INSERT INTO payment_decisions (
          payment_transaction_id, old_decision, new_decision, decision_maker_id, remarks, decided_at
        ) VALUES (?, ?, ?, ?, ?, ?)`
      ).run(txId, oldDecision, decision, req.user!.id, remarks || null, now);

      // Update case settlement_status to Partial / Pending Review without auto-settling Already Paid
      const caseId = Number(tx.case_id);
      const caseRow = db.prepare('SELECT * FROM cases WHERE id = ?').get(caseId) as Record<string, unknown>;
      if (caseRow && caseRow.settlement_status !== 'Settled') {
        const paidSum = (
          db
            .prepare(
              "SELECT COALESCE(SUM(amount_paise), 0) AS s FROM payment_transactions WHERE case_id = ? AND decision = 'PAID'"
            )
            .get(caseId) as { s: number }
        ).s;
        const nextSettlement =
          paidSum <= 0
            ? 'Unsettled'
            : paidSum >= Number(caseRow.principal_outstanding_paise)
              ? 'Pending Settlement Review'
              : 'Partial Payment';
        db.prepare('UPDATE cases SET settlement_status = ?, updated_at = ? WHERE id = ?').run(
          nextSettlement,
          now,
          caseId
        );
      }

      auditFromReq(req, {
        clientId: Number(tx.client_id),
        action: `PAYMENT_MARKED_${decision}`,
        entityType: 'payment_transaction',
        entityId: txId,
        before: { decision: oldDecision },
        after: { decision, remarks },
      });
    });

    res.json({ ok: true });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to record payment decision.' });
  }
});

// Separate financial reversal event
paymentsRouter.post('/:id/reverse', requireRole('MANAGEMENT'), (req: AuthedRequest, res) => {
  const txId = Number(req.params.id);
  const reason = String(req.body?.reason || '').trim();
  if (!reason) {
    res.status(400).json({ error: 'Reversal reason is mandatory.' });
    return;
  }

  const orgId = req.user!.organization_id;
  const now = nowUtcIso();

  try {
    withTransaction(() => {
      const tx = db
        .prepare('SELECT * FROM payment_transactions WHERE id = ? AND organization_id = ?')
        .get(txId, orgId) as Record<string, unknown> | undefined;
      if (!tx) throw new Error('Payment transaction not found.');
      if (tx.decision === 'REVERSED') throw new Error('Transaction is already reversed.');

      const revRef = `REV-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
      db.prepare(
        `INSERT INTO payment_reversals (
          payment_transaction_id, reversal_reference, amount_paise, reason, reversed_by, reversed_at
        ) VALUES (?, ?, ?, ?, ?, ?)`
      ).run(txId, revRef, Number(tx.amount_paise), reason, req.user!.id, now);

      const oldDecision = String(tx.decision);
      db.prepare(
        `UPDATE payment_transactions SET decision = 'REVERSED', decision_maker_id = ?, decision_at = ? WHERE id = ?`
      ).run(req.user!.id, now, txId);

      db.prepare(
        `INSERT INTO payment_decisions (
          payment_transaction_id, old_decision, new_decision, decision_maker_id, remarks, decided_at
        ) VALUES (?, ?, 'REVERSED', ?, ?, ?)`
      ).run(txId, oldDecision, req.user!.id, `Reversal ${revRef}: ${reason}`, now);

      auditFromReq(req, {
        clientId: Number(tx.client_id),
        action: 'PAYMENT_REVERSED',
        entityType: 'payment_transaction',
        entityId: txId,
        after: { reversalReference: revRef, reason },
      });
    });

    res.json({ ok: true });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Payment reversal failed.' });
  }
});

// Controlled management workflow to resolve unattributed / ambiguous ownership exceptions
paymentsRouter.post('/:id/resolve-attribution', requireRole('MANAGEMENT'), (req: AuthedRequest, res) => {
  const txId = Number(req.params.id);
  const ownerId = Number(req.body?.ownerId);
  if (!ownerId) {
    res.status(400).json({ error: 'Select an executive to resolve attribution.' });
    return;
  }

  const orgId = req.user!.organization_id;
  const now = nowUtcIso();

  try {
    withTransaction(() => {
      const tx = db
        .prepare('SELECT * FROM payment_transactions WHERE id = ? AND organization_id = ?')
        .get(txId, orgId) as Record<string, unknown> | undefined;
      if (!tx) throw new Error('Payment transaction not found.');

      const emp = db
        .prepare("SELECT id, name FROM users WHERE id = ? AND organization_id = ? AND role_code = 'EMPLOYEE'")
        .get(ownerId, orgId) as { id: number; name: string } | undefined;
      if (!emp) throw new Error('Valid executive not found.');

      db.prepare(
        `UPDATE payment_transactions
         SET attributed_owner_id = ?, attribution_status = 'ATTRIBUTED'
         WHERE id = ?`
      ).run(ownerId, txId);

      db.prepare(
        `INSERT INTO payment_attributions (
          payment_transaction_id, attributed_owner_id, ownership_history_id, attribution_status, resolved_at
        ) VALUES (?, ?, NULL, 'MANUAL_MANAGEMENT_RESOLUTION', ?)`
      ).run(txId, ownerId, now);

      auditFromReq(req, {
        clientId: Number(tx.client_id),
        action: 'PAYMENT_ATTRIBUTION_RESOLVED',
        entityType: 'payment_transaction',
        entityId: txId,
        after: { ownerId, ownerName: emp.name },
      });
    });

    res.json({ ok: true });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to resolve attribution.' });
  }
});

// Explicit management full settlement confirmation -> Already Paid
paymentsRouter.post('/settlements/confirm', requireRole('MANAGEMENT'), (req: AuthedRequest, res) => {
  const caseId = Number(req.body?.caseId);
  const remarks = String(req.body?.remarks || '').trim();
  if (!caseId) {
    res.status(400).json({ error: 'caseId is required.' });
    return;
  }

  const orgId = req.user!.organization_id;
  const now = nowUtcIso();

  try {
    withTransaction(() => {
      const c = db
        .prepare('SELECT * FROM cases WHERE id = ? AND organization_id = ?')
        .get(caseId, orgId) as Record<string, unknown> | undefined;
      if (!c) throw new Error('Case not found.');
      if (c.case_status === 'Already Paid' || c.settlement_status === 'Settled') {
        throw new Error('Case is already marked as Settled / Already Paid.');
      }

      // Close open ownership interval on settlement while preserving historical records
      db.prepare(
        `UPDATE case_ownership_history SET released_at = ?, release_reference = 'FULL_SETTLEMENT'
         WHERE case_id = ? AND released_at IS NULL`
      ).run(now, caseId);

      db.prepare(
        `UPDATE cases
         SET case_status = 'Already Paid', settlement_status = 'Settled', is_locked = 1,
             version = version + 1, updated_at = ?
         WHERE id = ?`
      ).run(now, caseId);

      db.prepare(
        `INSERT INTO case_settlements (organization_id, client_id, case_id, confirmed_by, confirmed_at, remarks)
         VALUES (?, ?, ?, ?, ?, ?)`
      ).run(orgId, Number(c.client_id), caseId, req.user!.id, now, remarks || null);

      db.prepare(
        `INSERT INTO case_status_history (organization_id, client_id, case_id, old_status, new_status, changed_by, reason, created_at)
         VALUES (?, ?, ?, ?, 'Already Paid', ?, ?, ?)`
      ).run(
        orgId,
        Number(c.client_id),
        caseId,
        String(c.case_status),
        req.user!.id,
        `Full settlement confirmed: ${remarks || 'Verified Paid'}`,
        now
      );

      auditFromReq(req, {
        clientId: Number(c.client_id),
        action: 'CASE_SETTLEMENT_CONFIRMED',
        entityType: 'case',
        entityId: caseId,
        after: { agreementId: c.agreement_id, remarks },
      });
    });

    res.json({ ok: true });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Settlement confirmation failed.' });
  }
});
