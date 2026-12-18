import crypto from 'node:crypto';
import { Router } from 'express';
import multer from 'multer';
import { db, nowUtcIso, parseAmountToPaise, withTransaction } from '../db.ts';
import {
  checkRateLimit,
  getAuthorizedClientIds,
  requireAuth,
  requireRole,
  safeParseSpreadsheet,
  sanitizeCsvCell,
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
    .get(...aggParams) as Record<string, number>;

  const discrepancyCases =
    user.role_code === 'MANAGEMENT'
      ? db
          .prepare(
            `SELECT c.id, c.agreement_id, c.customer_name, c.client_id, cl.name AS client_name,
                    c.principal_outstanding_paise, c.case_status, c.settlement_status,
                    COALESCE((SELECT SUM(pt.amount_paise) FROM payment_transactions pt WHERE pt.case_id = c.id AND pt.decision = 'PAID'), 0) AS net_paid_paise
             FROM cases c
             JOIN clients cl ON cl.id = c.client_id
             WHERE c.organization_id = ? AND c.client_id IN (${ph}) AND c.settlement_discrepancy_flag = 1
             ORDER BY c.updated_at DESC`
          )
          .all(user.organization_id, ...scopeClients)
      : [];

  totals.discrepancyCount = discrepancyCases.length;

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

  res.json({ transactions, totals, batches, discrepancyCases });
});

paymentsRouter.post('/upload', requireRole('MANAGEMENT'), upload.single('file'), (req: AuthedRequest, res) => {
  if (!checkRateLimit('payment_upload', String(req.user!.id), 20, 60_000)) {
    res.status(429).json({ error: 'Too many payment uploads. Please wait one minute.' });
    return;
  }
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
    const { rows } = safeParseSpreadsheet(req.file.buffer, req.file.originalname);
    const skipErrors = String(req.body?.skipErrors || '') === 'true' || req.body?.skipErrors === true;
    const orgId = req.user!.organization_id;
    const now = nowUtcIso();

    const seenRefs = new Set<string>();
    const validatedRows: Array<{
      rowNum: number;
      raw: Record<string, string>;
      caseId: number;
      agreementId: string;
      sourceRef: string;
      amountPaise: number;
      typeRaw: string;
      actualPaymentAt: string;
      attr: ReturnType<typeof resolveOwnershipAtTimestamp>;
    }> = [];
    const errors: Array<{ rowNumber: number; errorMessage: string; raw: Record<string, string> }> = [];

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
        if (seenRefs.has(sourceRef)) {
          rowErrors.push(`Duplicate Source Reference "${sourceRef}" inside file`);
        } else {
          const dup = db
            .prepare(
              'SELECT id FROM payment_transactions WHERE organization_id = ? AND client_id = ? AND source_reference = ?'
            )
            .get(orgId, clientId, sourceRef);
          if (dup) {
            rowErrors.push(`Duplicate Source Reference "${sourceRef}"`);
          }
        }
      }

      if (rowErrors.length > 0) {
        errors.push({ rowNumber: rowNum, errorMessage: rowErrors.join('; '), raw });
        return;
      }

      seenRefs.add(sourceRef);
      const attr = resolveOwnershipAtTimestamp(caseRow!.id, actualPaymentAt!);
      validatedRows.push({
        rowNum,
        raw,
        caseId: caseRow!.id,
        agreementId,
        sourceRef,
        amountPaise: amountPaise!,
        typeRaw,
        actualPaymentAt: actualPaymentAt!,
        attr,
      });
    });

    if (errors.length > 0 && !skipErrors) {
      const failedBatchId = withTransaction(() => {
        const batchRes = db
          .prepare(
            `INSERT INTO payment_upload_batches (
              organization_id, client_id, file_name, uploaded_by, total_rows, valid_rows, error_rows, status, created_at
            ) VALUES (?, ?, ?, ?, ?, 0, ?, 'FAILED', ?)`
          )
          .run(orgId, clientId, req.file!.originalname, req.user!.id, rows.length, errors.length, now);
        const batchId = Number(batchRes.lastInsertRowid);
        const insertErrStmt = db.prepare(
          `INSERT INTO payment_import_errors (upload_batch_id, row_number, raw_row_json, error_message)
           VALUES (?, ?, ?, ?)`
        );
        for (const err of errors) {
          insertErrStmt.run(batchId, err.rowNumber, JSON.stringify(err.raw), err.errorMessage);
        }
        return batchId;
      });
      res.status(400).json({
        error: `Batch rejected atomically: ${errors.length} invalid row(s) detected. Resolve errors or use the guided 3-step mapping wizard.`,
        batchId: failedBatchId,
        totalRows: rows.length,
        validRows: 0,
        errorRows: errors.length,
        errors: errors.slice(0, 40).map(({ rowNumber, errorMessage }) => ({ rowNumber, errorMessage })),
      });
      return;
    }

    const summary = withTransaction(() => {
      const batchRes = db
        .prepare(
          `INSERT INTO payment_upload_batches (
            organization_id, client_id, file_name, uploaded_by, total_rows, valid_rows, error_rows, status, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, 'COMMITTED', ?)`
        )
        .run(
          orgId,
          clientId,
          req.file!.originalname,
          req.user!.id,
          rows.length,
          validatedRows.length,
          errors.length,
          now
        );
      const batchId = Number(batchRes.lastInsertRowid);

      const insertErrStmt = db.prepare(
        `INSERT INTO payment_import_errors (upload_batch_id, row_number, raw_row_json, error_message)
         VALUES (?, ?, ?, ?)`
      );
      for (const err of errors) {
        insertErrStmt.run(batchId, err.rowNumber, JSON.stringify(err.raw), err.errorMessage);
      }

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

      let exceptionRows = 0;
      for (const item of validatedRows) {
        if (item.attr.attributionStatus !== 'ATTRIBUTED') exceptionRows += 1;
        const txInfo = insertTxStmt.run(
          orgId,
          clientId,
          item.caseId,
          item.agreementId,
          item.sourceRef,
          item.amountPaise,
          item.typeRaw,
          item.actualPaymentAt,
          item.attr.attributedOwnerId,
          item.attr.ownershipHistoryId,
          item.attr.attributionStatus,
          batchId,
          now
        );
        const txId = Number(txInfo.lastInsertRowid);
        insertAttrStmt.run(
          txId,
          item.attr.attributedOwnerId,
          item.attr.ownershipHistoryId,
          item.attr.attributionStatus,
          now
        );
      }

      auditFromReq(req, {
        clientId,
        action: 'PAYMENTS_UPLOADED',
        entityType: 'payment_upload_batch',
        entityId: batchId,
        after: { validRows: validatedRows.length, errorRows: errors.length, exceptionRows },
      });

      return {
        batchId,
        totalRows: rows.length,
        validRows: validatedRows.length,
        errorRows: errors.length,
        exceptionRows,
        errors: errors.slice(0, 40).map(({ rowNumber, errorMessage }) => ({ rowNumber, errorMessage })),
      };
    });

    res.status(201).json({ ok: true, ...summary });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Payment upload failed.' });
  }
});

const PAYMENT_FIELD_ALIASES: Record<string, string[]> = {
  agreement_id: ['agreement id', 'agreement_id', 'agreement no', 'loan no', 'account no', 'lan'],
  source_reference: ['source reference', 'source_reference', 'source ref', 'reference', 'txn id', 'utr', 'receipt no', 'transaction id'],
  amount: ['amount', 'amt', 'payment amount', 'collection amount', 'paid amount'],
  payment_type: ['payment type', 'payment_type', 'type', 'mode', 'category'],
  actual_date: ['actual payment date', 'payment date', 'date', 'txn date'],
  actual_time: ['actual payment time', 'payment time', 'time', 'txn time'],
  combined_datetime: ['actual payment timestamp', 'payment timestamp', 'date time', 'datetime'],
};

function autoDetectPaymentMapping(headers: string[]): Record<string, string> {
  const mapping: Record<string, string> = {};
  for (const [field, aliases] of Object.entries(PAYMENT_FIELD_ALIASES)) {
    const match = headers.find((h) => aliases.includes(h.trim().toLowerCase()));
    if (match) mapping[field] = match;
  }
  return mapping;
}

paymentsRouter.post('/batches/parse', requireRole('MANAGEMENT'), upload.single('file'), (req: AuthedRequest, res) => {
  if (!checkRateLimit('payment_upload', String(req.user!.id), 20, 60_000)) {
    res.status(429).json({ error: 'Too many payment upload requests. Please wait one minute.' });
    return;
  }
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
    const { headers, rows } = safeParseSpreadsheet(req.file.buffer, req.file.originalname);
    const suggestedMapping = autoDetectPaymentMapping(headers);
    const now = nowUtcIso();

    const batchId = withTransaction(() => {
      const batchRes = db
        .prepare(
          `INSERT INTO payment_upload_batches (
            organization_id, client_id, file_name, uploaded_by, total_rows, valid_rows, error_rows, status, mapping_json, created_at
          ) VALUES (?, ?, ?, ?, ?, 0, 0, 'PARSED', ?, ?)`
        )
        .run(
          req.user!.organization_id,
          clientId,
          req.file!.originalname,
          req.user!.id,
          rows.length,
          JSON.stringify(suggestedMapping),
          now
        );
      const id = Number(batchRes.lastInsertRowid);
      const insertStaged = db.prepare(
        `INSERT INTO payment_upload_staged_rows (upload_batch_id, row_number, raw_row_json) VALUES (?, ?, ?)`
      );
      rows.forEach((r, idx) => {
        insertStaged.run(id, idx + 2, JSON.stringify(r));
      });
      return id;
    });

    res.json({
      batchId,
      fileName: req.file.originalname,
      totalRows: rows.length,
      headers,
      suggestedMapping,
      sampleRows: rows.slice(0, 6),
    });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to parse payment sheet.' });
  }
});

function validateStagedPaymentRow(
  raw: Record<string, unknown>,
  mapping: Record<string, string>,
  orgId: number,
  clientId: number,
  seenRefs: Set<string>
): {
  valid: boolean;
  agreementId: string;
  sourceRef: string;
  amountPaise: number;
  typeRaw: string;
  actualPaymentAt: string;
  caseId: number;
  attributedOwnerId: number | null;
  ownershipHistoryId: number | null;
  attributionStatus: string;
  attributionReason: string;
  errors: string[];
} {
  const agreementId = String(raw[mapping.agreement_id] ?? '').trim();
  const sourceRef = String(raw[mapping.source_reference] ?? '').trim();
  const amountRaw = raw[mapping.amount];
  const typeRaw = String(raw[mapping.payment_type] ?? '').trim().toUpperCase();

  let dateRaw = mapping.actual_date ? raw[mapping.actual_date] : '';
  let timeRaw = mapping.actual_time ? raw[mapping.actual_time] : '';
  if (mapping.combined_datetime && raw[mapping.combined_datetime] !== undefined && String(raw[mapping.combined_datetime]).trim()) {
    const combo = String(raw[mapping.combined_datetime]).trim();
    const parts = combo.split(/[T\s]+/);
    if (parts.length >= 2) {
      dateRaw = parts[0];
      timeRaw = parts[1];
    }
  }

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
        .prepare('SELECT id FROM cases WHERE organization_id = ? AND client_id = ? AND agreement_id = ?')
        .get(orgId, clientId, agreementId) as { id: number } | undefined)
    : undefined;
  if (agreementId && !caseRow) {
    rowErrors.push(`Agreement ID "${agreementId}" not found for selected client`);
  }

  if (sourceRef) {
    if (seenRefs.has(sourceRef)) {
      rowErrors.push(`Duplicate Source Reference "${sourceRef}" inside file`);
    } else {
      const dup = db
        .prepare('SELECT id FROM payment_transactions WHERE organization_id = ? AND client_id = ? AND source_reference = ?')
        .get(orgId, clientId, sourceRef);
      if (dup) rowErrors.push(`Duplicate Source Reference "${sourceRef}" already exists`);
    }
  }

  if (rowErrors.length > 0) {
    return {
      valid: false,
      agreementId,
      sourceRef,
      amountPaise: 0,
      typeRaw,
      actualPaymentAt: '',
      caseId: 0,
      attributedOwnerId: null,
      ownershipHistoryId: null,
      attributionStatus: 'UNATTRIBUTED_EXCEPTION',
      attributionReason: '',
      errors: rowErrors,
    };
  }

  seenRefs.add(sourceRef);
  const attr = resolveOwnershipAtTimestamp(caseRow!.id, actualPaymentAt!);
  return {
    valid: true,
    agreementId,
    sourceRef,
    amountPaise: amountPaise!,
    typeRaw,
    actualPaymentAt: actualPaymentAt!,
    caseId: caseRow!.id,
    attributedOwnerId: attr.attributedOwnerId,
    ownershipHistoryId: attr.ownershipHistoryId,
    attributionStatus: attr.attributionStatus,
    attributionReason:
      attr.attributionStatus === 'ATTRIBUTED'
        ? 'Matched single ownership interval'
        : attr.attributionStatus === 'AMBIGUOUS'
          ? 'Overlapping ownership intervals at payment time'
          : 'No open ownership interval at payment time',
    errors: [],
  };
}

paymentsRouter.post('/batches/:batchId/validate', requireRole('MANAGEMENT'), (req: AuthedRequest, res) => {
  const batchId = Number(req.params.batchId);
  const orgId = req.user!.organization_id;
  const batch = db
    .prepare('SELECT * FROM payment_upload_batches WHERE id = ? AND organization_id = ?')
    .get(batchId, orgId) as Record<string, unknown> | undefined;

  if (!batch) {
    res.status(404).json({ error: 'Payment batch not found.' });
    return;
  }
  if (batch.status === 'COMMITTED') {
    res.status(409).json({ error: 'This payment batch has already been committed.' });
    return;
  }

  const mapping = (req.body?.mapping ?? {}) as Record<string, string>;
  if (!mapping.agreement_id || !mapping.source_reference || !mapping.amount || !mapping.payment_type || (!mapping.combined_datetime && (!mapping.actual_date || !mapping.actual_time))) {
    res.status(400).json({
      error: 'Column mapping must include Agreement ID, Source Reference, Amount, Payment Type, and Date/Time.',
    });
    return;
  }

  const clientId = Number(batch.client_id);
  const staged = db
    .prepare('SELECT row_number, raw_row_json FROM payment_upload_staged_rows WHERE upload_batch_id = ? ORDER BY row_number ASC')
    .all(batchId) as Array<{ row_number: number; raw_row_json: string }>;

  const users = db
    .prepare('SELECT id, name FROM users WHERE organization_id = ?')
    .all(orgId) as Array<{ id: number; name: string }>;
  const userMap = new Map(users.map((u) => [u.id, u.name]));

  const seenRefs = new Set<string>();
  let validRows = 0;
  let errorRows = 0;
  let exceptionRows = 0;
  const previewItems: Array<Record<string, unknown>> = [];
  const errors: Array<{ rowNumber: number; errorMessage: string }> = [];

  withTransaction(() => {
    db.prepare('DELETE FROM payment_import_errors WHERE upload_batch_id = ?').run(batchId);
    const insertErr = db.prepare(
      `INSERT INTO payment_import_errors (upload_batch_id, row_number, raw_row_json, error_message) VALUES (?, ?, ?, ?)`
    );

    for (const r of staged) {
      const raw = JSON.parse(r.raw_row_json) as Record<string, unknown>;
      const checked = validateStagedPaymentRow(raw, mapping, orgId, clientId, seenRefs);
      if (!checked.valid) {
        errorRows += 1;
        const msg = checked.errors.join('; ');
        insertErr.run(batchId, r.row_number, r.raw_row_json, msg);
        errors.push({ rowNumber: r.row_number, errorMessage: msg });
      } else {
        validRows += 1;
        if (checked.attributionStatus !== 'ATTRIBUTED') exceptionRows += 1;
        if (previewItems.length < 40) {
          previewItems.push({
            rowNumber: r.row_number,
            agreementId: checked.agreementId,
            sourceRef: checked.sourceRef,
            amountPaise: checked.amountPaise,
            paymentType: checked.typeRaw,
            actualPaymentAt: checked.actualPaymentAt,
            attributionStatus: checked.attributionStatus,
            attributedOwnerName: checked.attributedOwnerId
              ? userMap.get(checked.attributedOwnerId) || `User #${checked.attributedOwnerId}`
              : 'Unattributed',
          });
        }
      }
    }

    db.prepare(
      `UPDATE payment_upload_batches SET status = 'VALIDATED', mapping_json = ?, valid_rows = ?, error_rows = ? WHERE id = ?`
    ).run(JSON.stringify(mapping), validRows, errorRows, batchId);
  });

  res.json({
    batchId,
    totalRows: staged.length,
    validRows,
    errorRows,
    exceptionRows,
    previewItems,
    errors: errors.slice(0, 60),
  });
});

paymentsRouter.post('/batches/:batchId/commit', requireRole('MANAGEMENT'), (req: AuthedRequest, res) => {
  const batchId = Number(req.params.batchId);
  const skipErrors = Boolean(req.body?.skipErrors);
  const orgId = req.user!.organization_id;

  const batch = db
    .prepare('SELECT * FROM payment_upload_batches WHERE id = ? AND organization_id = ?')
    .get(batchId, orgId) as Record<string, unknown> | undefined;

  if (!batch) {
    res.status(404).json({ error: 'Payment batch not found.' });
    return;
  }
  if (batch.status === 'COMMITTED') {
    res.status(409).json({ error: 'This payment batch was already committed.' });
    return;
  }
  if (batch.status !== 'VALIDATED') {
    res.status(400).json({ error: 'Validate column mapping before committing this payment batch.' });
    return;
  }
  if (Number(batch.error_rows) > 0 && !skipErrors) {
    res.status(400).json({
      error: `Batch has ${batch.error_rows} invalid row(s). Resolve or choose "Commit Valid Rows Only".`,
    });
    return;
  }

  const mapping = JSON.parse(String(batch.mapping_json || '{}')) as Record<string, string>;
  const clientId = Number(batch.client_id);
  const staged = db
    .prepare('SELECT row_number, raw_row_json FROM payment_upload_staged_rows WHERE upload_batch_id = ? ORDER BY row_number ASC')
    .all(batchId) as Array<{ row_number: number; raw_row_json: string }>;

  const now = nowUtcIso();
  try {
    const result = withTransaction(() => {
      const seenRefs = new Set<string>();
      let inserted = 0;
      let exceptionRows = 0;
      let skipped = 0;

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

      for (const r of staged) {
        const raw = JSON.parse(r.raw_row_json) as Record<string, unknown>;
        const checked = validateStagedPaymentRow(raw, mapping, orgId, clientId, seenRefs);
        if (!checked.valid) {
          skipped += 1;
          continue;
        }
        if (checked.attributionStatus !== 'ATTRIBUTED') exceptionRows += 1;

        const txInfo = insertTxStmt.run(
          orgId,
          clientId,
          checked.caseId,
          checked.agreementId,
          checked.sourceRef,
          checked.amountPaise,
          checked.typeRaw,
          checked.actualPaymentAt,
          checked.attributedOwnerId,
          checked.ownershipHistoryId,
          checked.attributionStatus,
          batchId,
          now
        );
        const txId = Number(txInfo.lastInsertRowid);
        insertAttrStmt.run(
          txId,
          checked.attributedOwnerId,
          checked.ownershipHistoryId,
          checked.attributionStatus,
          now
        );
        inserted += 1;
      }

      if (inserted === 0) {
        throw new Error('Zero valid payment rows remained to commit.');
      }

      db.prepare("UPDATE payment_upload_batches SET status = 'COMMITTED', valid_rows = ?, error_rows = ? WHERE id = ?").run(
        inserted,
        skipped,
        batchId
      );
      db.prepare('DELETE FROM payment_upload_staged_rows WHERE upload_batch_id = ?').run(batchId);

      auditFromReq(req, {
        clientId,
        action: 'PAYMENTS_UPLOAD_COMMITTED',
        entityType: 'payment_upload_batch',
        entityId: batchId,
        after: { validRows: inserted, errorRows: skipped, exceptionRows },
      });

      return { batchId, validRows: inserted, errorRows: skipped, exceptionRows };
    });

    res.status(201).json({ ok: true, ...result });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to commit payment batch.' });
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
    lines.push([r.row_number, r.error_message, r.raw_row_json].map(sanitizeCsvCell).join(','));
  }

  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="payment_errors_${batchId}.csv"`);
  res.send(lines.join('\n'));
});

function syncSettlementOnPaymentChange(
  caseId: number,
  orgId: number,
  actorId: number,
  paymentTxId: number,
  triggerReason: string,
  now: string
): void {
  const caseRow = db.prepare('SELECT * FROM cases WHERE id = ? AND organization_id = ?').get(caseId, orgId) as
    | Record<string, unknown>
    | undefined;
  if (!caseRow) return;

  const paidSum = (
    db
      .prepare("SELECT COALESCE(SUM(amount_paise), 0) AS s FROM payment_transactions WHERE case_id = ? AND decision = 'PAID'")
      .get(caseId) as { s: number }
  ).s;

  const curSettlement = String(caseRow.settlement_status);
  if (curSettlement === 'FULLY_SETTLED') {
    if (paidSum < Number(caseRow.principal_outstanding_paise)) {
      db.prepare('UPDATE cases SET settlement_discrepancy_flag = 1, updated_at = ? WHERE id = ?').run(now, caseId);
      db.prepare(
        `INSERT INTO case_settlement_events (
          organization_id, client_id, case_id, old_settlement_status, new_settlement_status,
          old_case_status, new_case_status, actor_id, reason, payment_transaction_id, created_at
        ) VALUES (?, ?, ?, 'FULLY_SETTLED', 'FULLY_SETTLED', ?, ?, ?, ?, ?, ?)`
      ).run(
        orgId,
        Number(caseRow.client_id),
        caseId,
        String(caseRow.case_status),
        String(caseRow.case_status),
        actorId,
        `${triggerReason} — settlement discrepancy flagged; explicit Management downgrade confirmation required`,
        paymentTxId,
        now
      );
    }
    return;
  }

  const nextSettlement =
    paidSum <= 0
      ? 'UNPAID'
      : paidSum >= Number(caseRow.principal_outstanding_paise)
        ? 'PENDING_SETTLEMENT_REVIEW'
        : 'PARTIALLY_PAID';

  if (nextSettlement !== curSettlement) {
    db.prepare('UPDATE cases SET settlement_status = ?, updated_at = ? WHERE id = ?').run(
      nextSettlement,
      now,
      caseId
    );
    db.prepare(
      `INSERT INTO case_settlement_events (
        organization_id, client_id, case_id, old_settlement_status, new_settlement_status,
        old_case_status, new_case_status, actor_id, reason, payment_transaction_id, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      orgId,
      Number(caseRow.client_id),
      caseId,
      curSettlement,
      nextSettlement,
      String(caseRow.case_status),
      String(caseRow.case_status),
      actorId,
      triggerReason,
      paymentTxId,
      now
    );
  }
}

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

      // Update case settlement_status strictly using Section 5 codes without auto-settling
      syncSettlementOnPaymentChange(
        Number(tx.case_id),
        orgId,
        req.user!.id,
        txId,
        `Payment ${tx.source_reference} marked ${decision}${remarks ? `: ${remarks}` : ''}`,
        now
      );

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

      if (oldDecision === 'PAID') {
        syncSettlementOnPaymentChange(
          Number(tx.case_id),
          orgId,
          req.user!.id,
          txId,
          `Payment ${tx.source_reference} reversed (${revRef}): ${reason}`,
          now
        );
      }

      auditFromReq(req, {
        clientId: Number(tx.client_id),
        action: 'PAYMENT_REVERSED',
        entityType: 'payment_transaction',
        entityId: txId,
        after: { reversalReference: revRef, reason, previousDecision: oldDecision },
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

// Explicit management full settlement confirmation -> Closed Settled & FULLY_SETTLED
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
      if (c.case_status === 'Closed Settled' || c.settlement_status === 'FULLY_SETTLED') {
        throw new Error('Case is already marked as FULLY_SETTLED / Closed Settled.');
      }

      // Close open ownership interval on settlement while preserving historical records
      db.prepare(
        `UPDATE case_ownership_history SET released_at = ?, release_reference = 'FULL_SETTLEMENT'
         WHERE case_id = ? AND released_at IS NULL`
      ).run(now, caseId);

      db.prepare(
        `UPDATE cases
         SET case_status = 'Closed Settled', settlement_status = 'FULLY_SETTLED', is_locked = 1,
             settlement_discrepancy_flag = 0, version = version + 1, updated_at = ?
         WHERE id = ?`
      ).run(now, caseId);

      db.prepare(
        `INSERT INTO case_settlements (organization_id, client_id, case_id, confirmed_by, confirmed_at, remarks)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(case_id) DO UPDATE SET
           confirmed_by = excluded.confirmed_by,
           confirmed_at = excluded.confirmed_at,
           remarks = excluded.remarks`
      ).run(orgId, Number(c.client_id), caseId, req.user!.id, now, remarks || null);

      db.prepare(
        `INSERT INTO case_status_history (organization_id, client_id, case_id, old_status, new_status, changed_by, reason, created_at)
         VALUES (?, ?, ?, ?, 'Closed Settled', ?, ?, ?)`
      ).run(
        orgId,
        Number(c.client_id),
        caseId,
        String(c.case_status),
        req.user!.id,
        `Full settlement confirmed: ${remarks || 'Verified Paid'}`,
        now
      );

      db.prepare(
        `INSERT INTO case_settlement_events (
          organization_id, client_id, case_id, old_settlement_status, new_settlement_status,
          old_case_status, new_case_status, actor_id, reason, payment_transaction_id, created_at
        ) VALUES (?, ?, ?, ?, 'FULLY_SETTLED', ?, 'Closed Settled', ?, ?, NULL, ?)`
      ).run(
        orgId,
        Number(c.client_id),
        caseId,
        String(c.settlement_status),
        String(c.case_status),
        req.user!.id,
        remarks || 'Full settlement confirmed by Management',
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

// Explicit management confirmation required for every settlement downgrade (e.g. post-reversal / dispute)
paymentsRouter.post('/settlements/downgrade', requireRole('MANAGEMENT'), (req: AuthedRequest, res) => {
  const caseId = Number(req.body?.caseId);
  const targetSettlementStatus = String(req.body?.targetSettlementStatus || '').toUpperCase();
  const requestedCaseStatus = req.body?.targetCaseStatus ? String(req.body.targetCaseStatus).trim() : null;
  const reason = String(req.body?.reason || '').trim();

  if (!caseId || !reason) {
    res.status(400).json({ error: 'caseId and mandatory downgrade reason are required.' });
    return;
  }
  if (!['UNPAID', 'PARTIALLY_PAID', 'PENDING_SETTLEMENT_REVIEW'].includes(targetSettlementStatus)) {
    res.status(400).json({
      error: 'targetSettlementStatus must be UNPAID, PARTIALLY_PAID, or PENDING_SETTLEMENT_REVIEW.',
    });
    return;
  }

  const orgId = req.user!.organization_id;
  const now = nowUtcIso();

  try {
    const result = withTransaction(() => {
      const c = db
        .prepare('SELECT * FROM cases WHERE id = ? AND organization_id = ?')
        .get(caseId, orgId) as Record<string, unknown> | undefined;
      if (!c) throw new Error('Case not found.');

      if (
        c.settlement_status !== 'FULLY_SETTLED' &&
        Number(c.settlement_discrepancy_flag) !== 1 &&
        c.case_status !== 'Closed Settled'
      ) {
        throw new Error('Case is not currently settled or flagged for settlement downgrade.');
      }

      const allowedCaseTargets = [
        'Unassigned',
        'Ready to Assign',
        'Active',
        'Restricted / Under Review',
        'Rollback Assigned',
        'Rollback Closed',
      ];
      let nextCaseStatus = String(c.case_status);
      if (requestedCaseStatus) {
        if (!allowedCaseTargets.includes(requestedCaseStatus)) {
          throw new Error(`Invalid target case status "${requestedCaseStatus}".`);
        }
        nextCaseStatus = requestedCaseStatus;
      } else if (c.case_status === 'Closed Settled') {
        nextCaseStatus = c.current_owner_id !== null ? 'Active' : 'Ready to Assign';
      }

      if (nextCaseStatus === 'Active' && c.current_owner_id === null) {
        throw new Error('Cannot set downgraded case to Active without an assigned owner; select Ready to Assign or Unassigned.');
      }

      const nextLocked =
        nextCaseStatus === 'Restricted / Under Review' || nextCaseStatus.startsWith('Rollback') ? 1 : 0;

      db.prepare(
        `UPDATE cases
         SET settlement_status = ?, case_status = ?, is_locked = ?, settlement_discrepancy_flag = 0,
             version = version + 1, updated_at = ?
         WHERE id = ?`
      ).run(targetSettlementStatus, nextCaseStatus, nextLocked, now, caseId);

      db.prepare('DELETE FROM case_settlements WHERE case_id = ?').run(caseId);

      if (nextCaseStatus !== c.case_status) {
        db.prepare(
          `INSERT INTO case_status_history (organization_id, client_id, case_id, old_status, new_status, changed_by, reason, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
        ).run(
          orgId,
          Number(c.client_id),
          caseId,
          String(c.case_status),
          nextCaseStatus,
          req.user!.id,
          `Settlement downgraded to ${targetSettlementStatus}: ${reason}`,
          now
        );
      }

      db.prepare(
        `INSERT INTO case_settlement_events (
          organization_id, client_id, case_id, old_settlement_status, new_settlement_status,
          old_case_status, new_case_status, actor_id, reason, payment_transaction_id, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?)`
      ).run(
        orgId,
        Number(c.client_id),
        caseId,
        String(c.settlement_status),
        targetSettlementStatus,
        String(c.case_status),
        nextCaseStatus,
        req.user!.id,
        reason,
        now
      );

      auditFromReq(req, {
        clientId: Number(c.client_id),
        action: 'CASE_SETTLEMENT_DOWNGRADED',
        entityType: 'case',
        entityId: caseId,
        before: { settlement_status: c.settlement_status, case_status: c.case_status },
        after: { settlement_status: targetSettlementStatus, case_status: nextCaseStatus, reason },
      });

      return { settlementStatus: targetSettlementStatus, caseStatus: nextCaseStatus };
    });

    res.json({ ok: true, ...result });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Settlement downgrade failed.' });
  }
});
