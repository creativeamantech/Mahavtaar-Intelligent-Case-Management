import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import test, { after, before } from 'node:test';
import express from 'express';

// Isolated temporary database per run
const origCwd = process.cwd();
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mahavtaar-cr-audit-'));
process.chdir(tmpDir);

const { db, initSchema, parseAmountToPaise } = await import('../server/db.ts');
const { attachRequestRef } = await import('../server/security.ts');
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
): Promise<{ status: number; json: any; text: string }> {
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
  const text = await res.text();
  let json: any = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = { raw: text };
  }
  return { status: res.status, json, text };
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
    organizationName: 'Mahavtaar CR Verification Org',
    name: 'Chief Manager',
    email: 'mgmt@crverify.local',
    password: 'StrongPassword#2026',
  });
  assert.equal(setup.status, 201);
  mgmtToken = setup.json.token;

  const clientRes = await api('POST', '/api/v1/clients', mgmtToken, {
    name: 'Kotak Prime Test',
    code: 'KOTAK_CR',
  });
  assert.equal(clientRes.status, 201);
  clientId = clientRes.json.client.id;

  const uA = await api('POST', '/api/v1/users', mgmtToken, {
    name: 'Exec Alpha',
    email: 'alpha@crverify.local',
    password: 'EmpPassword#1',
    role_code: 'EMPLOYEE',
    city: 'Indore',
    client_ids: [clientId],
    eligible_cities: ['Indore', 'Bhopal'],
    eligible_buckets: ['B1', 'B2'],
    max_active_cases: 1, // Strict low capacity to verify enforcement + Management override
  });
  assert.equal(uA.status, 201);
  empAId = uA.json.id;

  const uB = await api('POST', '/api/v1/users', mgmtToken, {
    name: 'Exec Beta',
    email: 'beta@crverify.local',
    password: 'EmpPassword#2',
    role_code: 'EMPLOYEE',
    city: 'Bhopal',
    client_ids: [clientId],
    eligible_cities: ['Indore', 'Bhopal'],
    eligible_buckets: ['B1', 'B2', 'B3'],
    max_active_cases: 50,
  });
  assert.equal(uB.status, 201);
  empBId = uB.json.id;

  empAToken = (
    await api('POST', '/api/v1/auth/login', null, {
      email: 'alpha@crverify.local',
      password: 'EmpPassword#1',
    })
  ).json.token;

  empBToken = (
    await api('POST', '/api/v1/auth/login', null, {
      email: 'beta@crverify.local',
      password: 'EmpPassword#2',
    })
  ).json.token;

  // Seed 4 cases via Master Allocation import
  const masterCsv = [
    'Agreement ID,Customer Name,Mobile Number,City,Bucket,EMI,POS,Foreclosure Amount',
    'CR-001,Arjun Singh,9800020001,Indore,B1,5000.00,100000.00,104000.00',
    'CR-002,Meena Joshi,9800020002,Bhopal,B2,6000.00,120000.00,126000.00',
    'CR-003,Vikram Patel,9800020003,Indore,B3,7000.00,140000.00,148000.00',
    'CR-004,Kavita Rao,9800020004,Bhopal,B1,4000.00,80000.00,84000.00',
  ].join('\n');
  const fd = new FormData();
  fd.append('clientId', String(clientId));
  fd.append('file', new Blob([masterCsv], { type: 'text/csv' }), 'cr_master.csv');
  const p = await api('POST', '/api/v1/imports/master/parse', mgmtToken, fd);
  assert.equal(p.status, 200);
  const v = await api('POST', `/api/v1/imports/master/${p.json.batchId}/validate`, mgmtToken, {
    mapping: p.json.suggestedMapping,
  });
  assert.equal(v.status, 200);
  assert.equal(v.json.errorCount, 0);
  const c = await api('POST', `/api/v1/imports/master/${p.json.batchId}/commit`, mgmtToken, {
    skipErrors: false,
  });
  assert.equal(c.status, 200);
  assert.equal(c.json.inserted, 4);
});

after(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  process.chdir(origCwd);
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('CR-04: Monetary validation rejects >2 decimal places and scientific notation without truncation', async () => {
  assert.equal(parseAmountToPaise('100.12'), 10012);
  assert.equal(parseAmountToPaise('100.123'), null);
  assert.equal(parseAmountToPaise('1e5'), null);
  assert.equal(parseAmountToPaise('-10.00'), null);

  const badMasterCsv = [
    'Agreement ID,Customer Name,POS',
    'CR-BAD-DEC,Truncate Test,50000.125',
  ].join('\n');
  const fd = new FormData();
  fd.append('clientId', String(clientId));
  fd.append('file', new Blob([badMasterCsv], { type: 'text/csv' }), 'bad_dec.csv');
  const p = await api('POST', '/api/v1/imports/master/parse', mgmtToken, fd);
  const v = await api('POST', `/api/v1/imports/master/${p.json.batchId}/validate`, mgmtToken, {
    mapping: p.json.suggestedMapping,
  });
  assert.equal(v.status, 200);
  assert.equal(v.json.errorCount, 1);
  assert.ok(v.json.errors[0].errorMessage.includes('Invalid POS amount'));
});

test('CR-07: Executive capacity cap & override + allocation engine bucket filtering parity', async () => {
  const c1 = db.prepare("SELECT id FROM cases WHERE agreement_id = 'CR-001'").get() as { id: number };
  const c2 = db.prepare("SELECT id FROM cases WHERE agreement_id = 'CR-002'").get() as { id: number };
  const c3 = db.prepare("SELECT id FROM cases WHERE agreement_id = 'CR-003'").get() as { id: number };

  // Emp A has max_active_cases = 1. Assign CR-001 + CR-002 without override -> capacity allows 1 only
  const prevNoOverride = await api('POST', '/api/v1/allocations/preview', mgmtToken, {
    clientId,
    method: 'CAPACITY_BASED',
    selection: { caseIds: [c1.id, c2.id] },
    executiveIds: [empAId],
    config: { overrideCapacity: false },
  });
  assert.equal(prevNoOverride.status, 200);
  assert.equal(prevNoOverride.json.assignedCount, 1);
  assert.equal(prevNoOverride.json.unassignedCount, 1);

  const commit1 = await api('POST', '/api/v1/allocations/commit', mgmtToken, {
    previewToken: prevNoOverride.json.previewToken,
  });
  assert.equal(commit1.status, 200);
  assert.equal(commit1.json.totalCases, 1);

  const assignedFirst = db
    .prepare('SELECT id, agreement_id FROM cases WHERE client_id = ? AND current_owner_id = ?')
    .get(clientId, empAId) as { id: number; agreement_id: string };
  assert.ok(assignedFirst);
  const unassignedTargetId = assignedFirst.id === c1.id ? c2.id : c1.id;

  // Direct reassignment of the unassigned case to Emp A without override must fail capacity check (409)
  const directNoOv = await api('POST', '/api/v1/transfers/direct-reassign', mgmtToken, {
    caseIds: [unassignedTargetId],
    receivingEmployeeId: empAId,
    reason: 'Capacity test',
    overrideCapacity: false,
  });
  assert.equal(directNoOv.status, 409);
  assert.ok(directNoOv.json.error.includes('capacity exceeded'));

  // With Management explicit overrideCapacity = true, direct reassignment succeeds
  const directOv = await api('POST', '/api/v1/transfers/direct-reassign', mgmtToken, {
    caseIds: [unassignedTargetId],
    receivingEmployeeId: empAId,
    reason: 'Authorized capacity override',
    overrideCapacity: true,
  });
  assert.equal(directOv.status, 200);

  // Bucket-wise distribution respects eligible buckets (CR-003 is B3; only Emp B is eligible for B3)
  const bucketPrev = await api('POST', '/api/v1/allocations/preview', mgmtToken, {
    clientId,
    method: 'BUCKET_WISE',
    selection: { caseIds: [c3.id] },
    executiveIds: [empAId, empBId],
    config: { allowBucketFallback: false },
  });
  assert.equal(bucketPrev.status, 200);
  assert.equal(bucketPrev.json.assignedCount, 1);
  assert.equal(bucketPrev.json.assignments[0].newOwnerId, empBId);
  const bucketCommit = await api('POST', '/api/v1/allocations/commit', mgmtToken, {
    previewToken: bucketPrev.json.previewToken,
  });
  assert.equal(bucketCommit.status, 200);
  assert.equal(bucketCommit.json.totalCases, 1);
});

test('CR-08 & CR-06: Master import OWNER_MISMATCH validation + exact-timestamp ownership attribution + transfer cancel', async () => {
  // Verify CR-001 currently belongs to Emp A
  const c1 = db.prepare("SELECT id, current_owner_id FROM cases WHERE agreement_id = 'CR-001'").get() as {
    id: number;
    current_owner_id: number;
  };
  assert.equal(c1.current_owner_id, empAId);

  // Master Allocation import specifying different Current Owner on CR-001 must produce OWNER_MISMATCH error
  const mismatchCsv = [
    'Agreement ID,Customer Name,POS,Current Owner',
    'CR-001,Arjun Singh,100000.00,Exec Beta',
  ].join('\n');
  const fd = new FormData();
  fd.append('clientId', String(clientId));
  fd.append('file', new Blob([mismatchCsv], { type: 'text/csv' }), 'owner_mismatch.csv');
  const p = await api('POST', '/api/v1/imports/master/parse', mgmtToken, fd);
  const v = await api('POST', `/api/v1/imports/master/${p.json.batchId}/validate`, mgmtToken, {
    mapping: { ...p.json.suggestedMapping, current_owner: 'Current Owner' },
  });
  assert.equal(v.status, 200);
  assert.equal(v.json.errorCount, 1);
  assert.equal(v.json.errors[0].errorCode, 'OWNER_MISMATCH');

  // Transfer request cancel flow
  const trCancel = await api('POST', '/api/v1/transfers', empAToken, {
    caseIds: [c1.id],
    receivingEmployeeId: empBId,
    reason: 'Temporary request to cancel',
  });
  assert.equal(trCancel.status, 201);
  const cancelRes = await api('POST', `/api/v1/transfers/${trCancel.json.transferId}/cancel`, empAToken);
  assert.equal(cancelRes.status, 200);

  // Direct reassign CR-001 to Emp B so CR-001 has two contiguous half-open ownership periods [t0, tTransfer) and [tTransfer, null)
  const trExec = await api('POST', '/api/v1/transfers/direct-reassign', mgmtToken, {
    caseIds: [c1.id],
    receivingEmployeeId: empBId,
    reason: 'Split boundary check',
  });
  assert.equal(trExec.status, 200);

  const ohRows = db
    .prepare('SELECT id, owner_id, assigned_at, released_at FROM case_ownership_history WHERE case_id = ? ORDER BY id ASC')
    .all(c1.id) as Array<{ id: number; owner_id: number; assigned_at: string; released_at: string | null }>;
  assert.equal(ohRows.length, 2);
  assert.equal(ohRows[0].owner_id, empAId);
  assert.equal(ohRows[1].owner_id, empBId);
  assert.equal(ohRows[0].released_at, ohRows[1].assigned_at);

  // Payment recorded at exact transfer boundary released_at (= Emp B's assigned_at) must attribute to Emp B [assigned_at, released_at)
  const boundaryUtc = new Date(ohRows[1].assigned_at);
  const istBoundary = new Date(boundaryUtc.getTime() + 19800_000);
  const dtStr = istBoundary.toISOString().slice(0, 10);
  const tmStr = istBoundary.toISOString().slice(11, 19);

  // Wait: normalize backdate 1 second precision match so CSV HH:MM:SS hits exact UTC timestamp
  const exactSecIso = new Date(Math.floor(boundaryUtc.getTime() / 1000) * 1000).toISOString();
  db.prepare('UPDATE case_ownership_history SET released_at = ? WHERE id = ?').run(exactSecIso, ohRows[0].id);
  db.prepare('UPDATE case_ownership_history SET assigned_at = ? WHERE id = ?').run(exactSecIso, ohRows[1].id);
  const istExact = new Date(new Date(exactSecIso).getTime() + 19800_000);

  const payCsv = [
    'Agreement ID,Source Reference,Amount,Payment Type,Actual Payment Date,Actual Payment Time',
    `CR-001,CR-EXACT-BOUNDARY,25000.00,DAC,${istExact.toISOString().slice(0, 10)},${istExact.toISOString().slice(11, 19)}`,
  ].join('\n');
  const fdPay = new FormData();
  fdPay.append('clientId', String(clientId));
  fdPay.append('file', new Blob([payCsv], { type: 'text/csv' }), 'boundary_pay.csv');
  const up = await api('POST', '/api/v1/payments/upload', mgmtToken, fdPay);
  assert.equal(up.status, 201);
  assert.equal(up.json.validRows, 1);

  const txBoundary = db
    .prepare("SELECT attributed_owner_id, attribution_status FROM payment_transactions WHERE source_reference = 'CR-EXACT-BOUNDARY'")
    .get() as { attributed_owner_id: number; attribution_status: string };
  assert.equal(txBoundary.attribution_status, 'ATTRIBUTED');
  assert.equal(txBoundary.attributed_owner_id, empBId);
});

test('CR-05: Full Settlement Workflow + Discrepancy Flagging & Explicit Management Downgrade', async () => {
  const c1 = db.prepare("SELECT id, principal_outstanding_paise FROM cases WHERE agreement_id = 'CR-001'").get() as {
    id: number;
    principal_outstanding_paise: number;
  };
  assert.equal(c1.principal_outstanding_paise, 100000_00);

  const tx1 = db
    .prepare("SELECT id FROM payment_transactions WHERE source_reference = 'CR-EXACT-BOUNDARY'")
    .get() as { id: number };

  // Mark tx1 (25,000) PAID -> Case moves to PARTIALLY_PAID & stays Active
  await api('POST', `/api/v1/payments/${tx1.id}/decision`, mgmtToken, { decision: 'PAID' });
  let cState = db.prepare('SELECT settlement_status, case_status FROM cases WHERE id = ?').get(c1.id) as any;
  assert.equal(cState.settlement_status, 'PARTIALLY_PAID');
  assert.equal(cState.case_status, 'Active');

  // Upload second payment covering remaining 75,000 (100% POS covered)
  const ohOpen = db
    .prepare('SELECT assigned_at FROM case_ownership_history WHERE case_id = ? AND released_at IS NULL')
    .get(c1.id) as { assigned_at: string };
  const payAfter = new Date(new Date(ohOpen.assigned_at).getTime() + 60_000 + 19800_000);
  const payCsv2 = [
    'Agreement ID,Source Reference,Amount,Payment Type,Actual Payment Date,Actual Payment Time',
    `CR-001,CR-FULL-COVER,75000.00,DAC,${payAfter.toISOString().slice(0, 10)},${payAfter.toISOString().slice(11, 19)}`,
  ].join('\n');
  const fd2 = new FormData();
  fd2.append('clientId', String(clientId));
  fd2.append('file', new Blob([payCsv2], { type: 'text/csv' }), 'full_cover.csv');
  const up2 = await api('POST', '/api/v1/payments/upload', mgmtToken, fd2);
  assert.equal(up2.status, 201);

  const tx2 = db
    .prepare("SELECT id FROM payment_transactions WHERE source_reference = 'CR-FULL-COVER'")
    .get() as { id: number };
  await api('POST', `/api/v1/payments/${tx2.id}/decision`, mgmtToken, { decision: 'PAID' });

  // Without Management settlement confirmation, case moves to PENDING_SETTLEMENT_REVIEW (still Active, not Closed Settled)
  cState = db.prepare('SELECT settlement_status, case_status FROM cases WHERE id = ?').get(c1.id) as any;
  assert.equal(cState.settlement_status, 'PENDING_SETTLEMENT_REVIEW');
  assert.equal(cState.case_status, 'Active');

  // Explicit Management confirmation transitions to FULLY_SETTLED / Closed Settled
  const confRes = await api('POST', '/api/v1/payments/settlements/confirm', mgmtToken, {
    caseId: c1.id,
    remarks: 'Full closure verified',
  });
  assert.equal(confRes.status, 200);
  cState = db.prepare('SELECT settlement_status, case_status, settlement_discrepancy_flag FROM cases WHERE id = ?').get(c1.id) as any;
  assert.equal(cState.settlement_status, 'FULLY_SETTLED');
  assert.equal(cState.case_status, 'Closed Settled');
  assert.equal(cState.settlement_discrepancy_flag, 0);

  // Reverse tx2 on FULLY_SETTLED case -> must NOT auto-downgrade! Must flag settlement_discrepancy_flag = 1
  const revRes = await api('POST', `/api/v1/payments/${tx2.id}/reverse`, mgmtToken, {
    reason: 'Instrument returned unpaid',
  });
  assert.equal(revRes.status, 200);
  cState = db.prepare('SELECT settlement_status, case_status, settlement_discrepancy_flag FROM cases WHERE id = ?').get(c1.id) as any;
  assert.equal(cState.settlement_status, 'FULLY_SETTLED');
  assert.equal(cState.case_status, 'Closed Settled');
  assert.equal(cState.settlement_discrepancy_flag, 1);

  // Downgrade requires mandatory reason (400 if empty)
  const badDowngrade = await api('POST', '/api/v1/payments/settlements/downgrade', mgmtToken, {
    caseId: c1.id,
    targetSettlementStatus: 'PARTIALLY_PAID',
    reason: '',
  });
  assert.equal(badDowngrade.status, 400);

  // Explicit Management downgrade succeeds, clears discrepancy flag, and reopens case to Ready to Assign
  const okDowngrade = await api('POST', '/api/v1/payments/settlements/downgrade', mgmtToken, {
    caseId: c1.id,
    targetSettlementStatus: 'PARTIALLY_PAID',
    targetCaseStatus: 'Ready to Assign',
    reason: 'Reopened after instrument bounce',
  });
  assert.equal(okDowngrade.status, 200);
  cState = db.prepare('SELECT settlement_status, case_status, settlement_discrepancy_flag, is_locked FROM cases WHERE id = ?').get(c1.id) as any;
  assert.equal(cState.settlement_status, 'PARTIALLY_PAID');
  assert.equal(cState.case_status, 'Ready to Assign');
  assert.equal(cState.settlement_discrepancy_flag, 0);
  assert.equal(cState.is_locked, 0);
});

test('CR-10: Password change revokes other active sessions', async () => {
  // Login second session for Emp B
  const loginB2 = await api('POST', '/api/v1/auth/login', null, {
    email: 'beta@crverify.local',
    password: 'EmpPassword#2',
  });
  assert.equal(loginB2.status, 200);
  const secondToken = loginB2.json.token;

  // Emp B changes password using secondToken -> first empBToken must be revoked (401)
  const cpRes = await api('POST', '/api/v1/auth/change-password', secondToken, {
    currentPassword: 'EmpPassword#2',
    newPassword: 'EmpPassword#2_New',
  });
  assert.equal(cpRes.status, 200);

  const oldSessionCheck = await api('GET', '/api/v1/auth/me', empBToken);
  assert.equal(oldSessionCheck.status, 401);

  const currentSessionCheck = await api('GET', '/api/v1/auth/me', secondToken);
  assert.equal(currentSessionCheck.status, 200);
});
