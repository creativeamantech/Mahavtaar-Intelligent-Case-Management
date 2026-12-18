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

export const importsRouter = Router();
importsRouter.use(requireAuth, requireRole('MANAGEMENT'));

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 15 * 1024 * 1024 },
});

const ALLOWED_EXT = /\.(csv|xlsx|xls)$/i;

const FIELD_ALIASES: Record<string, string[]> = {
  agreement_id: ['agreement id', 'agreement_id', 'agreement no', 'loan no', 'account no', 'lan'],
  customer_name: ['customer name', 'customer_name', 'applicant name', 'borrower name', 'name'],
  mobile_number: ['mobile', 'mobile number', 'mobile_number', 'phone', 'contact no'],
  city: ['city', 'location', 'branch city', 'town'],
  bucket: ['bucket', 'dpd bucket', 'bkt', 'stage'],
  emi_amount: ['emi', 'emi amount', 'emi_amount', 'installment'],
  principal_outstanding: ['pos', 'principal outstanding', 'principal_outstanding', 'outstanding', 'total pos'],
  approximate_foreclosure_amount: ['foreclosure', 'foreclosure amount', 'approximate_foreclosure_amount', 'fc amount'],
  case_age_days: ['case age', 'case_age_days', 'dpd', 'age'],
  current_owner: ['current owner', 'current_owner', 'owner', 'executive', 'assigned to', 'executive name', 'executive email'],
};

function autoDetectMapping(headers: string[]): Record<string, string> {
  const mapping: Record<string, string> = {};
  for (const [field, aliases] of Object.entries(FIELD_ALIASES)) {
    const match = headers.find((h) => {
      const norm = h.trim().toLowerCase();
      return aliases.includes(norm);
    });
    if (match) mapping[field] = match;
  }
  return mapping;
}

importsRouter.get('/master/template.csv', (_req, res) => {
  const csv = [
    'Agreement ID,Customer Name,Mobile Number,City,Bucket,EMI Amount,Principal Outstanding,Approximate Foreclosure Amount,Case Age Days',
    'AGR9001001,Rohan Kulkarni,9826012345,Indore,B2,12500.00,185400.00,194200.00,45',
    'AGR9001002,Meera Deshmukh,9826098765,Pune,B1,8400.00,96200.00,101000.00,22',
  ].join('\n');
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename="master_allocation_template.csv"');
  res.send(csv);
});

importsRouter.get('/batches', (req: AuthedRequest, res) => {
  const orgId = req.user!.organization_id;
  const rows = db
    .prepare(
      `SELECT ib.*, cl.name AS client_name, u.name AS uploaded_by_name
       FROM import_batches ib
       JOIN clients cl ON cl.id = ib.client_id
       JOIN users u ON u.id = ib.uploaded_by
       WHERE ib.organization_id = ?
       ORDER BY ib.id DESC
       LIMIT 30`
    )
    .all(orgId);
  res.json({ batches: rows });
});

importsRouter.post('/master/parse', upload.single('file'), (req: AuthedRequest, res) => {
  if (!checkRateLimit('master_import', String(req.user!.id), 15, 60_000)) {
    res.status(429).json({ error: 'Too many import upload attempts. Please wait one minute.' });
    return;
  }
  const clientId = Number(req.body?.clientId);
  if (!clientId || !userCanAccessClient(req.user!, clientId)) {
    res.status(400).json({ error: 'Valid authorized clientId is required.' });
    return;
  }
  if (!req.file) {
    res.status(400).json({ error: 'Please upload a CSV, XLS, or XLSX file.' });
    return;
  }
  if (!ALLOWED_EXT.test(req.file.originalname)) {
    res.status(400).json({ error: 'Unsupported file type. Only .csv, .xls, and .xlsx files are accepted.' });
    return;
  }

  try {
    const { headers, rows } = safeParseSpreadsheet(req.file.buffer, req.file.originalname);
    const suggestedMapping = autoDetectMapping(headers);
    const now = nowUtcIso();

    const batchId = withTransaction(() => {
      const info = db
        .prepare(
          `INSERT INTO import_batches (
            organization_id, client_id, import_type, file_name, uploaded_by,
            total_rows, status, mapping_json, created_at
          ) VALUES (?, ?, 'MASTER_ALLOCATION', ?, ?, ?, 'PREVIEW', ?, ?)`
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
      const id = Number(info.lastInsertRowid);
      const insertRow = db.prepare(
        `INSERT INTO import_rows (import_batch_id, row_number, agreement_id, action_taken, raw_json)
         VALUES (?, ?, NULL, 'PARSED', ?)`
      );
      rows.forEach((row, idx) => {
        insertRow.run(id, idx + 2, JSON.stringify(row));
      });
      return id;
    });

    res.json({
      batchId,
      fileName: req.file.originalname,
      totalRows: rows.length,
      headers,
      suggestedMapping,
      sampleRows: rows.slice(0, 8),
    });
  } catch (err) {
    res.status(400).json({
      error: err instanceof Error ? `Could not parse spreadsheet: ${err.message}` : 'Invalid spreadsheet format.',
    });
  }
});

importsRouter.post('/master/:batchId/validate', (req: AuthedRequest, res) => {
  const batchId = Number(req.params.batchId);
  const orgId = req.user!.organization_id;
  const batch = db
    .prepare('SELECT * FROM import_batches WHERE id = ? AND organization_id = ?')
    .get(batchId, orgId) as Record<string, unknown> | undefined;

  if (!batch) {
    res.status(404).json({ error: 'Import batch not found.' });
    return;
  }
  if (batch.status !== 'PREVIEW') {
    res.status(409).json({ error: 'This import batch has already been finalized.' });
    return;
  }

  const mapping = (req.body?.mapping ?? {}) as Record<string, string>;
  if (!mapping.agreement_id || !mapping.customer_name || !mapping.principal_outstanding) {
    res.status(400).json({
      error: 'Column mapping must include Agreement ID, Customer Name, and Principal Outstanding.',
    });
    return;
  }

  const rawRows = db
    .prepare('SELECT id, row_number, raw_json FROM import_rows WHERE import_batch_id = ? ORDER BY row_number ASC')
    .all(batchId) as { id: number; row_number: number; raw_json: string }[];

  const seenAgreements = new Set<string>();
  const clientId = Number(batch.client_id);

  let insertCount = 0;
  let updateCount = 0;
  let errorCount = 0;
  const previewItems: Array<Record<string, unknown>> = [];
  const errorsList: Array<Record<string, unknown>> = [];

  withTransaction(() => {
    db.prepare('DELETE FROM import_errors WHERE import_batch_id = ?').run(batchId);
    const updateRowStmt = db.prepare(
      'UPDATE import_rows SET agreement_id = ?, action_taken = ? WHERE id = ?'
    );
    const insertErrStmt = db.prepare(
      `INSERT INTO import_errors (import_batch_id, row_number, agreement_id, error_code, error_message, raw_json)
       VALUES (?, ?, ?, ?, ?, ?)`
    );

    for (const r of rawRows) {
      const obj = JSON.parse(r.raw_json) as Record<string, unknown>;
      const agreementId = String(obj[mapping.agreement_id] ?? '').trim();
      const customerName = String(obj[mapping.customer_name] ?? '').trim();
      const posRaw = obj[mapping.principal_outstanding];
      const posPaise = parseAmountToPaise(posRaw);

      const emiPaise = mapping.emi_amount ? parseAmountToPaise(obj[mapping.emi_amount] ?? 0) : 0;
      const fcPaise = mapping.approximate_foreclosure_amount
        ? parseAmountToPaise(obj[mapping.approximate_foreclosure_amount] ?? 0)
        : 0;

      const rowErrors: Array<{ code: string; msg: string }> = [];
      if (!agreementId) rowErrors.push({ code: 'VALIDATION_ERROR', msg: 'Missing Agreement ID' });
      if (!customerName) rowErrors.push({ code: 'VALIDATION_ERROR', msg: 'Missing Customer Name' });
      if (posPaise === null) rowErrors.push({ code: 'VALIDATION_ERROR', msg: `Invalid POS amount "${String(posRaw ?? '')}"` });
      if (mapping.emi_amount && String(obj[mapping.emi_amount] ?? '').trim() !== '' && emiPaise === null) {
        rowErrors.push({ code: 'VALIDATION_ERROR', msg: `Invalid EMI amount "${String(obj[mapping.emi_amount])}"` });
      }
      if (
        mapping.approximate_foreclosure_amount &&
        String(obj[mapping.approximate_foreclosure_amount] ?? '').trim() !== '' &&
        fcPaise === null
      ) {
        rowErrors.push({
          code: 'VALIDATION_ERROR',
          msg: `Invalid Foreclosure amount "${String(obj[mapping.approximate_foreclosure_amount])}"`,
        });
      }
      if (agreementId && seenAgreements.has(agreementId)) {
        rowErrors.push({ code: 'DUPLICATE_AGREEMENT', msg: `Duplicate Agreement ID "${agreementId}" in file` });
      }

      const existingCase =
        agreementId && rowErrors.length === 0
          ? (db
              .prepare(
                `SELECT c.id, c.city, c.bucket, c.principal_outstanding_paise, c.emi_amount_paise,
                        c.current_owner_id, u.name AS current_owner_name, u.email AS current_owner_email
                 FROM cases c
                 LEFT JOIN users u ON u.id = c.current_owner_id
                 WHERE c.organization_id = ? AND c.client_id = ? AND c.agreement_id = ?`
              )
              .get(orgId, clientId, agreementId) as Record<string, unknown> | undefined)
          : undefined;

      if (existingCase && mapping.current_owner) {
        const importedOwnerRaw = String(obj[mapping.current_owner] ?? '').trim();
        if (importedOwnerRaw) {
          const normImported = importedOwnerRaw.toLowerCase();
          const dbOwnerName = String(existingCase.current_owner_name || '').trim().toLowerCase();
          const dbOwnerEmail = String(existingCase.current_owner_email || '').trim().toLowerCase();
          const dbIsUnassigned = existingCase.current_owner_id === null;
          const matchesExisting = dbIsUnassigned
            ? normImported === 'unassigned'
            : normImported === dbOwnerName || (dbOwnerEmail && normImported === dbOwnerEmail);
          if (!matchesExisting) {
            const dbOwnerLabel = dbIsUnassigned
              ? 'Unassigned'
              : String(existingCase.current_owner_name || `User #${existingCase.current_owner_id}`);
            rowErrors.push({
              code: 'OWNER_MISMATCH',
              msg: `Owner mismatch for "${agreementId}": import has "${importedOwnerRaw}", database has "${dbOwnerLabel}" (ownership cannot be overwritten via Master Import)`,
            });
          }
        }
      }

      if (rowErrors.length > 0) {
        errorCount += 1;
        const msg = rowErrors.map((e) => e.msg).join('; ');
        const errorCode = rowErrors.some((e) => e.code === 'OWNER_MISMATCH')
          ? 'OWNER_MISMATCH'
          : rowErrors[0].code;
        updateRowStmt.run(agreementId || null, 'ERROR', r.id);
        insertErrStmt.run(batchId, r.row_number, agreementId || null, errorCode, msg, r.raw_json);
        errorsList.push({ rowNumber: r.row_number, agreementId, errorCode, errorMessage: msg });
        continue;
      }

      seenAgreements.add(agreementId);
      const action = existingCase ? 'UPDATE' : 'INSERT';
      if (existingCase) updateCount += 1;
      else insertCount += 1;

      updateRowStmt.run(agreementId, action, r.id);

      if (previewItems.length < 30) {
        previewItems.push({
          rowNumber: r.row_number,
          action,
          agreementId,
          customerName,
          city: mapping.city ? String(obj[mapping.city] ?? '').trim() : '',
          bucket: mapping.bucket ? String(obj[mapping.bucket] ?? '').trim() : '',
          emiPaise: emiPaise ?? 0,
          posPaise,
        });
      }
    }

    db.prepare(
      `UPDATE import_batches SET mapping_json = ?, inserted_rows = ?, updated_rows = ?, error_rows = ? WHERE id = ?`
    ).run(JSON.stringify(mapping), insertCount, updateCount, errorCount, batchId);
  });

  res.json({
    batchId,
    totalRows: rawRows.length,
    insertCount,
    updateCount,
    errorCount,
    previewItems,
    errors: errorsList.slice(0, 50),
  });
});

importsRouter.post('/master/:batchId/commit', (req: AuthedRequest, res) => {
  const batchId = Number(req.params.batchId);
  const skipErrors = Boolean(req.body?.skipErrors);
  const orgId = req.user!.organization_id;

  const batch = db
    .prepare('SELECT * FROM import_batches WHERE id = ? AND organization_id = ?')
    .get(batchId, orgId) as Record<string, unknown> | undefined;

  if (!batch) {
    res.status(404).json({ error: 'Import batch not found.' });
    return;
  }
  if (batch.status !== 'PREVIEW') {
    res.status(409).json({ error: 'This import batch was already committed or closed.' });
    return;
  }

  if (Number(batch.error_rows) > 0 && !skipErrors) {
    res.status(400).json({
      error: `Batch has ${batch.error_rows} validation error(s). Review the error report or choose "Commit Valid Rows Only".`,
    });
    return;
  }

  const mapping = JSON.parse(String(batch.mapping_json || '{}')) as Record<string, string>;
  const clientId = Number(batch.client_id);
  const rows = db
    .prepare(
      `SELECT row_number, agreement_id, action_taken, raw_json
       FROM import_rows
       WHERE import_batch_id = ? AND action_taken IN ('INSERT', 'UPDATE')
       ORDER BY row_number ASC`
    )
    .all(batchId) as { row_number: number; agreement_id: string; action_taken: string; raw_json: string }[];

  if (rows.length === 0) {
    res.status(400).json({ error: 'No valid rows available to commit.' });
    return;
  }

  const now = nowUtcIso();
  const summary = withTransaction(() => {
    let inserted = 0;
    let updated = 0;

    const insertCaseStmt = db.prepare(
      `INSERT INTO cases (
        organization_id, client_id, agreement_id, customer_name, mobile_number,
        city, bucket, emi_amount_paise, principal_outstanding_paise,
        approximate_foreclosure_amount_paise, current_owner_id, case_status,
        settlement_status, is_locked, case_age_days, version, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, 'Unassigned', 'UNPAID', 0, ?, 1, ?, ?)`
    );

    const insertStatusStmt = db.prepare(
      `INSERT INTO case_status_history (organization_id, client_id, case_id, old_status, new_status, changed_by, reason, created_at)
       VALUES (?, ?, ?, NULL, 'Unassigned', ?, ?, ?)`
    );

    const insertAttrHistStmt = db.prepare(
      `INSERT INTO case_attributes_history (
        organization_id, client_id, case_id, attribute_name, old_value, new_value,
        effective_from, changed_by, import_batch_id, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );

    for (const r of rows) {
      const obj = JSON.parse(r.raw_json) as Record<string, unknown>;
      const agreementId = r.agreement_id;
      const customerName = String(obj[mapping.customer_name] ?? '').trim();
      const mobileNumber = mapping.mobile_number ? String(obj[mapping.mobile_number] ?? '').trim() || null : null;
      const city = mapping.city ? String(obj[mapping.city] ?? '').trim() || null : null;
      const bucket = mapping.bucket ? String(obj[mapping.bucket] ?? '').trim() || null : null;
      const emiPaise = mapping.emi_amount ? parseAmountToPaise(obj[mapping.emi_amount] ?? 0) ?? 0 : 0;
      const posPaise = parseAmountToPaise(obj[mapping.principal_outstanding]) ?? 0;
      const fcPaise = mapping.approximate_foreclosure_amount
        ? parseAmountToPaise(obj[mapping.approximate_foreclosure_amount] ?? 0) ?? 0
        : 0;
      const ageDays = mapping.case_age_days ? Math.max(0, Math.round(Number(obj[mapping.case_age_days] || 0))) : 0;

      const existing = db
        .prepare('SELECT * FROM cases WHERE organization_id = ? AND client_id = ? AND agreement_id = ?')
        .get(orgId, clientId, agreementId) as Record<string, unknown> | undefined;

      if (!existing) {
        const info = insertCaseStmt.run(
          orgId,
          clientId,
          agreementId,
          customerName,
          mobileNumber,
          city,
          bucket,
          emiPaise,
          posPaise,
          fcPaise,
          ageDays,
          now,
          now
        );
        const newCaseId = Number(info.lastInsertRowid);
        insertStatusStmt.run(orgId, clientId, newCaseId, req.user!.id, `Master import batch #${batchId}`, now);
        inserted += 1;
      } else {
        const caseId = Number(existing.id);
        const trackedDiffs: Array<[string, string | null, string | null]> = [
          ['customer_name', String(existing.customer_name ?? ''), customerName],
          ['mobile_number', existing.mobile_number ? String(existing.mobile_number) : null, mobileNumber],
          ['city', existing.city ? String(existing.city) : null, city],
          ['bucket', existing.bucket ? String(existing.bucket) : null, bucket],
          ['emi_amount_paise', String(existing.emi_amount_paise), String(emiPaise)],
          ['principal_outstanding_paise', String(existing.principal_outstanding_paise), String(posPaise)],
          [
            'approximate_foreclosure_amount_paise',
            String(existing.approximate_foreclosure_amount_paise),
            String(fcPaise),
          ],
        ];

        for (const [attr, oldVal, newVal] of trackedDiffs) {
          if ((oldVal ?? '') !== (newVal ?? '')) {
            insertAttrHistStmt.run(
              orgId,
              clientId,
              caseId,
              attr,
              oldVal,
              newVal,
              now,
              req.user!.id,
              batchId,
              now
            );
          }
        }

        // Preserve current_owner_id, case_status, settlement_status, is_locked!
        db.prepare(
          `UPDATE cases SET
             customer_name = ?, mobile_number = COALESCE(?, mobile_number),
             city = COALESCE(?, city), bucket = COALESCE(?, bucket),
             emi_amount_paise = ?, principal_outstanding_paise = ?,
             approximate_foreclosure_amount_paise = ?, case_age_days = ?,
             version = version + 1, updated_at = ?
           WHERE id = ?`
        ).run(customerName, mobileNumber, city, bucket, emiPaise, posPaise, fcPaise, ageDays, now, caseId);

        updated += 1;
      }
    }

    db.prepare(
      `UPDATE import_batches SET status = 'COMMITTED', inserted_rows = ?, updated_rows = ? WHERE id = ?`
    ).run(inserted, updated, batchId);

    auditFromReq(req, {
      clientId,
      action: 'MASTER_IMPORT_COMMITTED',
      entityType: 'import_batch',
      entityId: batchId,
      after: { inserted, updated, skippedErrors: skipErrors ? Number(batch.error_rows) : 0 },
    });

    return { inserted, updated };
  });

  res.json({ ok: true, batchId, ...summary });
});

importsRouter.get('/:batchId/errors.csv', (req: AuthedRequest, res) => {
  const batchId = Number(req.params.batchId);
  const batch = db
    .prepare('SELECT id FROM import_batches WHERE id = ? AND organization_id = ?')
    .get(batchId, req.user!.organization_id);
  if (!batch) {
    res.status(404).json({ error: 'Import batch not found.' });
    return;
  }

  const errors = db
    .prepare('SELECT row_number, agreement_id, error_code, error_message FROM import_errors WHERE import_batch_id = ? ORDER BY row_number ASC')
    .all(batchId) as Array<Record<string, unknown>>;

  const lines = ['Row Number,Agreement ID,Error Code,Error Message'];
  for (const e of errors) {
    lines.push([e.row_number, e.agreement_id ?? '', e.error_code, e.error_message].map(sanitizeCsvCell).join(','));
  }

  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="import_errors_batch_${batchId}.csv"`);
  res.send(lines.join('\n'));
});
