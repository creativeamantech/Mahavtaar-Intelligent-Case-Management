import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import test, { after, before } from 'node:test';
import express from 'express';

// Switch cwd to an isolated temporary directory BEFORE importing server/db.ts
const origCwd = process.cwd();
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mahavtaar-audit-remed-'));
process.chdir(tmpDir);

const { db, initSchema } = await import('../server/db.ts');
const { attachRequestRef, resolveSafeStoragePath, sanitizeCsvCell } = await import('../server/security.ts');
const { authRouter } = await import('../server/routes/auth.ts');
const { clientsAndUsersRouter } = await import('../server/routes/clientsAndUsers.ts');
const { casesRouter, ownershipRouter } = await import('../server/routes/cases.ts');
const { importsRouter } = await import('../server/routes/imports.ts');
const { allocationsRouter } = await import('../server/routes/allocations.ts');
const { releasesRouter } = await import('../server/routes/releases.ts');
const { transfersRouter } = await import('../server/routes/transfers.ts');
const { paymentsRouter } = await import('../server/routes/payments.ts');
const { rollbackRouter } = await import('../server/routes/rollback.ts');
const { dashboardRouter, reportsRouter } = await import('../server/routes/reportsAndDashboard.ts');

let server: http.Server;
let baseUrl = '';

let mgmtToken = '';
let empAToken = '';
let empBToken = '';
let empAId = 0;
let empBId = 0;
let clientId = 0;

async function api(
  method: string,
  urlPath: string,
  token: string | null,
  body?: unknown
): Promise<{ status: number; json: any; text: string; buffer: Buffer }> {
  const headers: Record<string, string> = {};
  if (token) headers['Authorization'] = `Bearer ${token}`;
  if (body !== undefined && !(body instanceof FormData)) {
    headers['Content-Type'] = 'application/json';
  }
  const res = await fetch(`${baseUrl}${urlPath}`, {
    method,
    headers,
    body: body === undefined ? undefined : body instanceof FormData ? body : JSON.stringify(body),
  });
  const ab = await res.arrayBuffer();
  const buffer = Buffer.from(ab);
  const text = buffer.toString('utf8');
  let json: any = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = { raw: text };
  }
  return { status: res.status, json, text, buffer };
}

before(async () => {
  initSchema();
  const app = express();
  app.use(express.json({ limit: '5mb' }));
  app.use(attachRequestRef);
  app.use('/api/v1/auth', authRouter);
  app.use('/api/v1', clientsAndUsersRouter);
  app.use('/api/v1/cases', casesRouter);
  app.use('/api/v1/ownership', ownershipRouter);
  app.use('/api/v1/imports', importsRouter);
  app.use('/api/v1/allocations', allocationsRouter);
  app.use('/api/v1/releases', releasesRouter);
  app.use('/api/v1/transfers', transfersRouter);
  app.use('/api/v1/payments', paymentsRouter);
  app.use('/api/v1/rollback', rollbackRouter);
  app.use('/api/v1/dashboard', dashboardRouter);
  app.use('/api/v1/reports', reportsRouter);

  await new Promise<void>((resolve) => {
    server = app.listen(0, '127.0.0.1', () => {
      const addr = server.address() as { port: number };
      baseUrl = `http://127.0.0.1:${addr.port}`;
      resolve();
    });
  });

  const setup = await api('POST', '/api/v1/auth/bootstrap-admin', null, {
    organizationName: 'Mahavtaar Remediation Org',
    name: 'Audit Admin',
    email: 'admin@remediation.local',
    password: 'StrongPassword#2026',
  });
  assert.equal(setup.status, 201);
  mgmtToken = setup.json.token;

  const clRes = await api('POST', '/api/v1/clients', mgmtToken, {
    name: 'Axis Retail Collections',
    code: 'AXIS_RET',
    contact_email: 'ops@axis.test',
  });
  assert.equal(clRes.status, 201);
  clientId = clRes.json.client.id;

  const uA = await api('POST', '/api/v1/users', mgmtToken, {
    name: 'Exec Alpha',
    email: 'alpha@remediation.local',
    password: 'EmpPassword#1',
    role_code: 'EMPLOYEE',
    city: 'Indore',
    client_ids: [clientId],
    eligible_cities: ['Indore', 'Bhopal', 'Ujjain'],
    eligible_buckets: ['B1', 'B2', 'B3'],
    default_weight: 1.0,
    max_active_cases: 100,
  });
  assert.equal(uA.status, 201);
  empAId = uA.json.id;

  const uB = await api('POST', '/api/v1/users', mgmtToken, {
    name: 'Exec Beta',
    email: 'beta@remediation.local',
    password: 'EmpPassword#2',
    role_code: 'EMPLOYEE',
    city: 'Bhopal',
    client_ids: [clientId],
    eligible_cities: ['Indore', 'Bhopal', 'Ujjain'],
    eligible_buckets: ['B1', 'B2', 'B3'],
    default_weight: 3.0,
    max_active_cases: 100,
  });
  assert.equal(uB.status, 201);
  empBId = uB.json.id;

  empAToken = (
    await api('POST', '/api/v1/auth/login', null, {
      email: 'alpha@remediation.local',
      password: 'EmpPassword#1',
    })
  ).json.token;

  empBToken = (
    await api('POST', '/api/v1/auth/login', null, {
      email: 'beta@remediation.local',
      password: 'EmpPassword#2',
    })
  ).json.token;

  const csv = [
    'Agreement ID,Customer Name,Mobile Number,City,Bucket,EMI,POS,Foreclosure Amount,Case Age',
    'AGR-R001,Ramesh Verma,9800010001,Indore,B1,5000.00,100000.00,105000.00,45',
    'AGR-R002,Sita Sharma,9800010002,Bhopal,B2,7000.00,180000.00,190000.00,60',
    'AGR-R003,Mohan Das,9800010003,Indore,B1,4000.00,90000.00,95000.00,30',
    'AGR-R004,Geeta Devi,9800010004,Bhopal,B3,9000.00,240000.00,255000.00,90',
    'AGR-R005,Karan Mehta,9800010005,Ujjain,B2,6000.00,120000.00,126000.00,50',
  ].join('\n');
  const fd = new FormData();
  fd.append('clientId', String(clientId));
  fd.append('file', new Blob([csv], { type: 'text/csv' }), 'remediation_master.csv');
  const parsed = await api('POST', '/api/v1/imports/master/parse', mgmtToken, fd);
  assert.equal(parsed.status, 200);
  const validated = await api('POST', `/api/v1/imports/master/${parsed.json.batchId}/validate`, mgmtToken, {
    mapping: parsed.json.suggestedMapping,
  });
  assert.equal(validated.status, 200);
  const committed = await api('POST', `/api/v1/imports/master/${parsed.json.batchId}/commit`, mgmtToken, {
    skipErrors: false,
  });
  assert.equal(committed.status, 200);
  assert.equal(committed.json.inserted, 5);

  // Assign AGR-R001 & AGR-R002 to Exec Alpha initially
  const cases = (await api('GET', `/api/v1/cases?clientId=${clientId}`, mgmtToken)).json.rows as Array<{
    id: number;
    agreement_id: string;
  }>;
  const c1 = cases.find((c) => c.agreement_id === 'AGR-R001')!;
  const c2 = cases.find((c) => c.agreement_id === 'AGR-R002')!;

  const prev = await api('POST', '/api/v1/allocations/preview', mgmtToken, {
    clientId,
    method: 'EQUAL',
    selection: { caseIds: [c1.id, c2.id] },
    executiveIds: [empAId],
    config: {},
  });
  assert.equal(prev.status, 200);
  const com = await api('POST', '/api/v1/allocations/commit', mgmtToken, {
    previewToken: prev.json.previewToken,
  });
  assert.equal(com.status, 200);
});

after(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  process.chdir(origCwd);
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('1. Case Notes Visibility (Internal Management Notes Hidden from Employees)', async () => {
  const c1 = db.prepare("SELECT id FROM cases WHERE agreement_id = 'AGR-R001'").get() as { id: number };

  const mgmtInternal = await api('POST', `/api/v1/cases/${c1.id}/notes`, mgmtToken, {
    note_text: 'Internal risk escalation: potential fraud review',
    is_internal: true,
  });
  assert.equal(mgmtInternal.status, 201);

  const mgmtShared = await api('POST', `/api/v1/cases/${c1.id}/notes`, mgmtToken, {
    note_text: 'Shared instruction: confirm alternate phone number',
    is_internal: false,
  });
  assert.equal(mgmtShared.status, 201);

  const empNote = await api('POST', `/api/v1/cases/${c1.id}/notes`, empAToken, {
    note_text: 'Customer promised callback tomorrow',
    is_internal: true, // Employee attempt to flag internal must be coerced to shared (0)
  });
  assert.equal(empNote.status, 201);

  const mgmtDetail = await api('GET', `/api/v1/cases/${c1.id}`, mgmtToken);
  assert.equal(mgmtDetail.status, 200);
  assert.equal(mgmtDetail.json.notes.length, 3);

  const empDetail = await api('GET', `/api/v1/cases/${c1.id}`, empAToken);
  assert.equal(empDetail.status, 200);
  assert.equal(empDetail.json.notes.length, 2);
  assert.ok(!empDetail.json.notes.some((n: any) => n.note_text.includes('Internal risk escalation')));

  // Unassigned Emp B cannot add notes or inspect c1
  const empBForbidden = await api('POST', `/api/v1/cases/${c1.id}/notes`, empBToken, {
    note_text: 'Unauthorized',
  });
  assert.equal(empBForbidden.status, 403);
});

test('2. Case Documents Upload, Authenticated Download, Delete & Traversal Protection', async () => {
  const c1 = db.prepare("SELECT id FROM cases WHERE agreement_id = 'AGR-R001'").get() as { id: number };

  // Path traversal guard check
  assert.throws(() => resolveSafeStoragePath(path.join(tmpDir, 'uploads'), '../../etc/passwd'));

  const fd = new FormData();
  fd.append('document_type', 'Field Visit Photo');
  fd.append('file', new Blob(['%PDF-1.4 CONTENT-PROOF'], { type: 'application/pdf' }), 'visit_proof.pdf');
  const upRes = await api('POST', `/api/v1/cases/${c1.id}/documents`, empAToken, fd);
  assert.equal(upRes.status, 201);
  const docId = upRes.json.document.id;

  // Emp A can download own case document
  const dlA = await api('GET', `/api/v1/cases/${c1.id}/documents/${docId}/download`, empAToken);
  assert.equal(dlA.status, 200);
  assert.equal(dlA.text, '%PDF-1.4 CONTENT-PROOF');

  // Emp B cannot download Emp A's document
  const dlB = await api('GET', `/api/v1/cases/${c1.id}/documents/${docId}/download`, empBToken);
  assert.equal(dlB.status, 403);

  // Emp A cannot delete document (Management only)
  const delEmp = await api('DELETE', `/api/v1/cases/${c1.id}/documents/${docId}`, empAToken);
  assert.equal(delEmp.status, 403);

  // Management downloads and deletes
  const dlMgmt = await api('GET', `/api/v1/cases/${c1.id}/documents/${docId}/download`, mgmtToken);
  assert.equal(dlMgmt.status, 200);
  const delMgmt = await api('DELETE', `/api/v1/cases/${c1.id}/documents/${docId}`, mgmtToken);
  assert.equal(delMgmt.status, 200);
});

test('3. Case Restriction (RESTRICT / CLEAR), Allocation Exclusion & Ownership Endpoint', async () => {
  const c3 = db.prepare("SELECT id FROM cases WHERE agreement_id = 'AGR-R003'").get() as { id: number };

  const rest = await api('POST', `/api/v1/cases/${c3.id}/restriction`, mgmtToken, {
    action: 'RESTRICT',
    reason: 'Legal dispute flagged by bank',
  });
  assert.equal(rest.status, 200);
  assert.equal(rest.json.nextStatus, 'Restricted / Under Review');
  assert.equal(rest.json.isLocked, true);

  // Smart Allocation Engine must exclude locked/restricted case
  const blockedPrev = await api('POST', '/api/v1/allocations/preview', mgmtToken, {
    clientId,
    method: 'EQUAL',
    selection: { caseIds: [c3.id] },
    executiveIds: [empAId],
    config: {},
  });
  assert.equal(blockedPrev.status, 200);
  assert.equal(blockedPrev.json.eligibleCasesCount, 0);
  assert.equal(blockedPrev.json.assignedCount, 0);
  assert.equal(blockedPrev.json.excludedCases.length, 1);

  // Management dashboard reflects restricted KPI
  const dash = await api('GET', `/api/v1/dashboard/management?clientId=${clientId}`, mgmtToken);
  assert.equal(dash.json.kpis.restrictedCases, 1);
  assert.equal(dash.json.kpis.restrictedPosPaise, 90000_00);

  // Clear restriction returns case to Unassigned
  const clr = await api('POST', `/api/v1/cases/${c3.id}/restriction`, mgmtToken, {
    action: 'CLEAR',
    reason: 'Dispute resolved cleanly',
  });
  assert.equal(clr.status, 200);
  assert.equal(clr.json.nextStatus, 'Unassigned');
  assert.equal(clr.json.isLocked, false);

  // Dedicated ownership endpoint check
  const c1 = db.prepare("SELECT id FROM cases WHERE agreement_id = 'AGR-R001'").get() as { id: number };
  const ownRes = await api('GET', `/api/v1/ownership/${c1.id}`, empAToken);
  assert.equal(ownRes.status, 200);
  assert.equal(ownRes.json.ownershipHistory.length, 1);
});

test('4. Controlled Attribute Correction & Point-in-Time City/Bucket Attribution in Reports', async () => {
  const c1 = db.prepare("SELECT id FROM cases WHERE agreement_id = 'AGR-R001'").get() as { id: number };
  const oh = db
    .prepare('SELECT id FROM case_ownership_history WHERE case_id = ? AND released_at IS NULL')
    .get(c1.id) as { id: number };

  // Backdate ownership to 15 days ago
  const dStart = new Date(Date.now() - 15 * 86_400_000).toISOString();
  db.prepare('UPDATE case_ownership_history SET assigned_at = ? WHERE id = ?').run(dStart, oh.id);

  // Insert an old Paid DAC payment 10 days ago when AGR-R001 was in Indore / B1
  const oldPayDate = new Date(Date.now() - 10 * 86_400_000).toISOString();
  db.prepare(
    `INSERT INTO payment_transactions (
      organization_id, client_id, case_id, agreement_id, source_reference,
      amount_paise, payment_type, actual_payment_at, decision,
      attributed_owner_id, ownership_history_id, attribution_status, created_at
    ) VALUES (1, ?, ?, 'AGR-R001', 'TXN-HIST-CITY-1', 1200000, 'DAC', ?, 'PAID', ?, ?, 'ATTRIBUTED', ?)`
  ).run(clientId, c1.id, oldPayDate, empAId, oh.id, oldPayDate);

  // Now correct AGR-R001 city Indore -> Jaipur, bucket B1 -> B2 AFTER oldPayDate
  const patchAttr = await api('PATCH', `/api/v1/cases/${c1.id}/attributes`, mgmtToken, {
    city: 'Jaipur',
    bucket: 'B2',
    reason: 'Branch transfer to Jaipur',
  });
  assert.equal(patchAttr.status, 200);
  assert.equal(patchAttr.json.changedCount, 2);

  // Ensure payment 10 days ago is STILL attributed to historical Indore & B1 in city_dac / bucket_dac!
  const cityDac = await api('GET', `/api/v1/reports/city_dac?clientId=${clientId}`, mgmtToken);
  assert.equal(cityDac.status, 200);
  const indoreRow = cityDac.json.rows.find((r: any) => r.city === 'Indore');
  const jaipurRow = cityDac.json.rows.find((r: any) => r.city === 'Jaipur');
  assert.equal(indoreRow?.dac_paise, 12000_00);
  assert.equal(jaipurRow?.dac_paise ?? 0, 0);

  const bucketDac = await api('GET', `/api/v1/reports/bucket_dac?clientId=${clientId}`, mgmtToken);
  const b1Row = bucketDac.json.rows.find((r: any) => r.bucket === 'B1');
  assert.equal(b1Row?.dac_paise, 12000_00);
});

test('5. Saved Filter Presets CRUD & Multi-Agreement Case Drill-Down', async () => {
  const createF = await api('POST', '/api/v1/cases/saved-filters', mgmtToken, {
    name: 'High Value Bhopal Cases',
    scope: 'CASES',
    clientId,
    filters: { city: 'Bhopal', minPos: '150000' },
  });
  assert.equal(createF.status, 201);
  const fid = createF.json.filter.id;

  const listF = await api('GET', '/api/v1/cases/saved-filters?scope=CASES', mgmtToken);
  assert.equal(listF.status, 200);
  assert.equal(listF.json.filters.length, 1);
  assert.equal(listF.json.filters[0].filters.city, 'Bhopal');

  // Drill-down by exact agreementIds
  const drillRes = await api(
    'GET',
    `/api/v1/cases?clientId=${clientId}&agreementIds=AGR-R002,AGR-R004`,
    mgmtToken
  );
  assert.equal(drillRes.status, 200);
  assert.equal(drillRes.json.total, 2);

  const delF = await api('DELETE', `/api/v1/cases/saved-filters/${fid}`, mgmtToken);
  assert.equal(delF.status, 200);
});

test('6. Smart Allocation Remainder Rules, City-Wise Weighted & Bulk Parse / Failed CSV', async () => {
  const unassigned = (
    await api('GET', `/api/v1/cases?clientId=${clientId}&assignedState=UNASSIGNED`, mgmtToken)
  ).json.rows as Array<{ id: number; agreement_id: string }>;
  assert.equal(unassigned.length, 3); // AGR-R003, AGR-R004, AGR-R005

  // Test HIGHEST_WEIGHT remainder rule: Emp B weight 3.0 vs Emp A weight 1.0 across 3 cases
  const prevHighest = await api('POST', '/api/v1/allocations/preview', mgmtToken, {
    clientId,
    method: 'WEIGHTED',
    selection: { caseIds: unassigned.map((u) => u.id) },
    executiveIds: [empAId, empBId],
    config: { remainderRule: 'HIGHEST_WEIGHT' },
  });
  assert.equal(prevHighest.status, 200);
  assert.equal(prevHighest.json.assignedCount, 3);
  const empBSummary = prevHighest.json.perExecutive.find((e: any) => e.executiveId === empBId);
  assert.ok(empBSummary.addedCases >= 2);

  // Test FIRST_EXEC remainder rule with EQUAL 3 cases across 2 execs
  const prevFirst = await api('POST', '/api/v1/allocations/preview', mgmtToken, {
    clientId,
    method: 'EQUAL',
    selection: { caseIds: unassigned.map((u) => u.id) },
    executiveIds: [empAId, empBId],
    config: { remainderRule: 'FIRST_EXEC' },
  });
  assert.equal(prevFirst.status, 200);
  assert.equal(prevFirst.json.perExecutive[0].addedCases, 2);

  // Test bulk-parse and FAILED batch error CSV export
  const bulkCsv = [
    'LAN Number,Collector Name',
    'AGR-R003,Exec Alpha',
    'AGR-UNKNOWN,Nobody Here',
  ].join('\n');
  const fdParse = new FormData();
  fdParse.append('clientId', String(clientId));
  fdParse.append('file', new Blob([bulkCsv], { type: 'text/csv' }), 'bulk.csv');
  const parseRes = await api('POST', '/api/v1/allocations/bulk-parse', mgmtToken, fdParse);
  assert.equal(parseRes.status, 200);
  assert.deepEqual(parseRes.json.headers, ['LAN Number', 'Collector Name']);

  const fdVal = new FormData();
  fdVal.append('clientId', String(clientId));
  fdVal.append('mode', 'EXCEL');
  fdVal.append('agreementCol', 'LAN Number');
  fdVal.append('executiveCol', 'Collector Name');
  fdVal.append('stripInvalid', 'false');
  fdVal.append('file', new Blob([bulkCsv], { type: 'text/csv' }), 'bulk.csv');
  const valRes = await api('POST', '/api/v1/allocations/bulk-validate', mgmtToken, fdVal);
  assert.equal(valRes.status, 200);
  assert.equal(valRes.json.errorCount, 1);
  assert.ok(valRes.json.failedBatchId > 0);

  const errCsv = await api(
    'GET',
    `/api/v1/allocations/batches/${valRes.json.failedBatchId}/errors.csv`,
    mgmtToken
  );
  assert.equal(errCsv.status, 200);
  assert.ok(errCsv.text.includes('AGREEMENT_NOT_FOUND'));
});

test('7. 3-Step Payment Import Wizard (Parse -> Validate -> Commit)', async () => {
  const istNow = new Date(Date.now() - 3600_000 + 19800_000);
  const dtStr = istNow.toISOString().slice(0, 10);
  const tmStr = istNow.toISOString().slice(11, 19);

  const payCsv = [
    'LAN ID,Receipt Ref,Amt Paid,Mode,Date,Time',
    `AGR-R002,WIZ-TXN-001,15000.00,DAC,${dtStr},${tmStr}`,
    `AGR-R002,WIZ-TXN-BAD,-100.00,DAC,${dtStr},${tmStr}`,
  ].join('\n');

  const fd = new FormData();
  fd.append('clientId', String(clientId));
  fd.append('file', new Blob([payCsv], { type: 'text/csv' }), 'wizard_pay.csv');
  const parseRes = await api('POST', '/api/v1/payments/batches/parse', mgmtToken, fd);
  assert.equal(parseRes.status, 200);
  const batchId = parseRes.json.batchId;

  const valRes = await api('POST', `/api/v1/payments/batches/${batchId}/validate`, mgmtToken, {
    mapping: {
      agreement_id: 'LAN ID',
      source_reference: 'Receipt Ref',
      amount: 'Amt Paid',
      payment_type: 'Mode',
      actual_date: 'Date',
      actual_time: 'Time',
    },
  });
  assert.equal(valRes.status, 200);
  assert.equal(valRes.json.validRows, 1);
  assert.equal(valRes.json.errorRows, 1);

  // Strict commit without skipErrors must fail
  const strictFail = await api('POST', `/api/v1/payments/batches/${batchId}/commit`, mgmtToken, {
    skipErrors: false,
  });
  assert.equal(strictFail.status, 400);

  // Commit valid rows with skipErrors = true
  const commitOk = await api('POST', `/api/v1/payments/batches/${batchId}/commit`, mgmtToken, {
    skipErrors: true,
  });
  assert.equal(commitOk.status, 201);
  assert.equal(commitOk.json.validRows, 1);
  assert.equal(commitOk.json.errorRows, 1);

  const errCsv = await api('GET', `/api/v1/payments/batches/${batchId}/errors.csv`, mgmtToken);
  assert.equal(errCsv.status, 200);
  assert.ok(errCsv.text.includes('Invalid positive amount'));
});

test('8. Employee Release Clarification Resubmit & Ready-Pool Filters', async () => {
  const c2 = db.prepare("SELECT id FROM cases WHERE agreement_id = 'AGR-R002'").get() as { id: number };

  const relRes = await api('POST', '/api/v1/releases', empAToken, {
    caseIds: [c2.id],
    releaseReason: 'Customer not contactable',
    lastFeedback: 'Tried 3 times',
    remarks: 'Initial submit',
  });
  assert.equal(relRes.status, 201);
  const reqId = relRes.json.requestIds[0];

  // Management requests clarification
  const clarRes = await api('POST', `/api/v1/releases/${reqId}/review`, mgmtToken, {
    decision: 'CLARIFICATION_REQUESTED',
    reviewRemarks: 'Confirm neighbor verification',
  });
  assert.equal(clarRes.status, 200);

  // Employee resubmits clarification
  const resubRes = await api('POST', `/api/v1/releases/${reqId}/resubmit`, empAToken, {
    releaseReason: 'Customer shifted',
    lastFeedback: 'Confirmed shifted by security guard',
    remarks: 'Verified with society gatekeeper',
  });
  assert.equal(resubRes.status, 200);

  // Management approves into Ready Pool
  const appRes = await api('POST', `/api/v1/releases/${reqId}/review`, mgmtToken, {
    decision: 'APPROVE',
    reviewRemarks: 'Approved after clarification',
  });
  assert.equal(appRes.status, 200);

  const today = new Date().toISOString().slice(0, 10);
  const poolRes = await api(
    'GET',
    `/api/v1/releases/ready-pool?clientId=${clientId}&previousOwnerId=${empAId}&dateFrom=${today}&dateTo=${today}`,
    mgmtToken
  );
  assert.equal(poolRes.status, 200);
  assert.equal(poolRes.json.rows.length, 1);
  assert.equal(poolRes.json.rows[0].agreement_id, 'AGR-R002');
  assert.ok(poolRes.json.facets.previousExecutives.some((e: any) => e.id === empAId));
});

test('9. Organization Profile, Client Settings, SQLite Backup Download & CSV Formula Sanitization', async () => {
  // CSV Formula Injection Sanitization unit & export verification
  assert.equal(sanitizeCsvCell('=CMD|calc'), `'=CMD|calc`);
  assert.equal(sanitizeCsvCell('=SUM(A1,B1)'), `"'=SUM(A1,B1)"`);
  assert.equal(sanitizeCsvCell('+1+1'), `'+1+1`);
  assert.equal(sanitizeCsvCell('-2+3'), `'-2+3`);
  assert.equal(sanitizeCsvCell('@SUM(A1)'), `'@SUM(A1)`);

  const orgPatch = await api('PATCH', '/api/v1/organizations/current', mgmtToken, {
    name: 'Mahavtaar Updated Agency',
  });
  assert.equal(orgPatch.status, 200);
  assert.equal(orgPatch.json.organization.name, 'Mahavtaar Updated Agency');

  const putSetting = await api('PUT', `/api/v1/clients/${clientId}/settings`, mgmtToken, {
    key: 'sla_target_days',
    value: 21,
  });
  assert.equal(putSetting.status, 200);

  const getSetting = await api('GET', `/api/v1/clients/${clientId}/settings`, mgmtToken);
  assert.equal(getSetting.status, 200);
  assert.equal(getSetting.json.settings.sla_target_days, 21);

  // Raw SQLite binary backup download is permanently disabled (410)
  const rawBackup = await api('GET', '/api/v1/settings/backup.db', mgmtToken);
  assert.equal(rawBackup.status, 410);

  // Sanitized JSON backup requires password confirmation
  const badPwBackup = await api('POST', '/api/v1/settings/export-org-backup', mgmtToken, {
    currentPassword: 'WrongPassword!',
  });
  assert.equal(badPwBackup.status, 401);

  const okBackup = await api('POST', '/api/v1/settings/export-org-backup', mgmtToken, {
    currentPassword: 'StrongPassword#2026',
  });
  assert.equal(okBackup.status, 200);
  assert.ok(Array.isArray(okBackup.json.cases));

  // Employees cannot export org backup
  const empBackup = await api('POST', '/api/v1/settings/export-org-backup', empAToken, {
    currentPassword: 'EmpPassword#1',
  });
  assert.equal(empBackup.status, 403);
});
