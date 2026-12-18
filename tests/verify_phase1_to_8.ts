import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import test, { after, before } from 'node:test';
import express from 'express';

// Switch cwd to an isolated temporary directory BEFORE importing server/db.ts
const origCwd = process.cwd();
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mahavtaar-e2e-'));
process.chdir(tmpDir);

const { db, initSchema } = await import('../server/db.ts');
const { attachRequestRef } = await import('../server/security.ts');
const { authRouter } = await import('../server/routes/auth.ts');
const { clientsAndUsersRouter } = await import('../server/routes/clientsAndUsers.ts');
const { casesRouter } = await import('../server/routes/cases.ts');
const { importsRouter } = await import('../server/routes/imports.ts');
const { allocationsRouter } = await import('../server/routes/allocations.ts');
const { releasesRouter } = await import('../server/routes/releases.ts');
const { transfersRouter } = await import('../server/routes/transfers.ts');
const { paymentsRouter } = await import('../server/routes/payments.ts');
const { rollbackRouter } = await import('../server/routes/rollback.ts');
const { dashboardRouter, reportsRouter } = await import('../server/routes/reportsAndDashboard.ts');
const { parsePaymentTimestampUtc } = await import('../server/services/paymentAttribution.ts');

let server: http.Server;
let baseUrl = '';

let mgmtToken = '';
let empAToken = '';
let empBToken = '';
let empAId = 0;
let empBId = 0;
let clientAId = 0;
let clientBId = 0;

async function api(
  method: string,
  urlPath: string,
  token: string | null,
  body?: unknown
): Promise<{ status: number; json: any }> {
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
  return { status: res.status, json };
}

before(async () => {
  initSchema();
  const app = express();
  app.use(express.json({ limit: '5mb' }));
  app.use(attachRequestRef);
  app.use('/api/v1/auth', authRouter);
  app.use('/api/v1', clientsAndUsersRouter);
  app.use('/api/v1/cases', casesRouter);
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

  // 1. Setup first admin cleanly (no hardcoded seed admin)
  const setup = await api('POST', '/api/v1/auth/bootstrap-admin', null, {
    organizationName: 'Mahavtaar Enterprises Test',
    name: 'Chief Admin',
    email: 'admin@mahavtaar-test.local',
    password: 'StrongPassword#2026',
  });
  assert.equal(setup.status, 201);
  mgmtToken = setup.json.token;

  // 2. Create two clients (Client A authorized for Emp A/B; Client B restricted to Admin only)
  const cA = await api('POST', '/api/v1/clients', mgmtToken, {
    name: 'IDFC FIRST Test',
    code: 'IDFC_TST',
  });
  assert.equal(cA.status, 201);
  clientAId = cA.json.client.id;

  const cB = await api('POST', '/api/v1/clients', mgmtToken, {
    name: 'Restricted Bank Test',
    code: 'RST_BNK',
  });
  assert.equal(cB.status, 201);
  clientBId = cB.json.client.id;

  // 3. Create Emp A & Emp B with Client A access only
  const uA = await api('POST', '/api/v1/users', mgmtToken, {
    name: 'Exec Alpha',
    email: 'alpha@mahavtaar-test.local',
    password: 'EmpPassword#1',
    role_code: 'EMPLOYEE',
    city: 'Indore',
    client_ids: [clientAId],
    eligible_cities: ['Indore', 'Bhopal'],
    eligible_buckets: ['B1', 'B2', 'B3'],
    max_active_cases: 50,
  });
  assert.equal(uA.status, 201);
  empAId = uA.json.id;

  const uB = await api('POST', '/api/v1/users', mgmtToken, {
    name: 'Exec Beta',
    email: 'beta@mahavtaar-test.local',
    password: 'EmpPassword#2',
    role_code: 'EMPLOYEE',
    city: 'Bhopal',
    client_ids: [clientAId],
    eligible_cities: ['Indore', 'Bhopal'],
    eligible_buckets: ['B1', 'B2', 'B3'],
    max_active_cases: 50,
  });
  assert.equal(uB.status, 201);
  empBId = uB.json.id;

  const loginA = await api('POST', '/api/v1/auth/login', null, {
    email: 'alpha@mahavtaar-test.local',
    password: 'EmpPassword#1',
  });
  assert.equal(loginA.status, 200);
  empAToken = loginA.json.token;

  const loginB = await api('POST', '/api/v1/auth/login', null, {
    email: 'beta@mahavtaar-test.local',
    password: 'EmpPassword#2',
  });
  assert.equal(loginB.status, 200);
  empBToken = loginB.json.token;

  // 4. Import master allocation CSV cases for Client A & Client B
  const csvA = [
    'Agreement ID,Customer Name,Mobile Number,City,Bucket,EMI,POS,Foreclosure Amount',
    'AGR-1001,Customer One,9800000001,Indore,B1,5000.00,100000.00,105000.00',
    'AGR-1002,Customer Two,9800000002,Bhopal,B2,8000.00,200000.00,210000.00',
    'AGR-1003,Customer Three,9800000003,Indore,B3,6500.00,150000.00,158000.00',
    'AGR-1004,Customer Four,9800000004,Bhopal,B1,4500.00,80000.00,84000.00',
  ].join('\n');
  const fdA = new FormData();
  fdA.append('clientId', String(clientAId));
  fdA.append('file', new Blob([csvA], { type: 'text/csv' }), 'master_a.csv');
  const parseA = await api('POST', '/api/v1/imports/master/parse', mgmtToken, fdA);
  assert.equal(parseA.status, 200);
  const valA = await api('POST', `/api/v1/imports/master/${parseA.json.batchId}/validate`, mgmtToken, {
    mapping: parseA.json.suggestedMapping,
  });
  assert.equal(valA.status, 200);
  assert.equal(valA.json.errorCount, 0);
  const confA = await api('POST', `/api/v1/imports/master/${parseA.json.batchId}/commit`, mgmtToken, {
    skipErrors: false,
  });
  assert.equal(confA.status, 200);
  assert.equal(confA.json.inserted, 4);

  const csvB = [
    'Agreement ID,Customer Name,Mobile Number,City,Bucket,EMI,POS,Foreclosure Amount',
    'AGR-B999,Secret Customer,9900000999,Mumbai,B4,9000.00,300000.00,315000.00',
  ].join('\n');
  const fdB = new FormData();
  fdB.append('clientId', String(clientBId));
  fdB.append('file', new Blob([csvB], { type: 'text/csv' }), 'master_b.csv');
  const parseB = await api('POST', '/api/v1/imports/master/parse', mgmtToken, fdB);
  assert.equal(parseB.status, 200);
  await api('POST', `/api/v1/imports/master/${parseB.json.batchId}/validate`, mgmtToken, {
    mapping: parseB.json.suggestedMapping,
  });
  await api('POST', `/api/v1/imports/master/${parseB.json.batchId}/commit`, mgmtToken, {
    skipErrors: false,
  });
});

after(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  process.chdir(origCwd);
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('1. Ownership, Atomic Allocation Preview/Commit & Stale Version Prevention', async () => {
  const casesRes = await api('GET', `/api/v1/cases?clientId=${clientAId}`, mgmtToken);
  const cases = casesRes.json.rows as Array<{ id: number; agreement_id: string }>;
  const c1 = cases.find((c) => c.agreement_id === 'AGR-1001')!;
  const c2 = cases.find((c) => c.agreement_id === 'AGR-1002')!;

  // Preview assignment of AGR-1001 & AGR-1002 to Exec Alpha
  const preview = await api('POST', '/api/v1/allocations/preview', mgmtToken, {
    clientId: clientAId,
    method: 'EQUAL',
    selection: { caseIds: [c1.id, c2.id] },
    executiveIds: [empAId],
    config: {},
  });
  assert.equal(preview.status, 200);
  assert.equal(preview.json.assignedCount, 2);

  // Simulate concurrent modification bumping version on c1 before commit -> must fail atomically!
  db.prepare('UPDATE cases SET version = version + 1 WHERE id = ?').run(c1.id);
  const staleCommit = await api('POST', '/api/v1/allocations/commit', mgmtToken, {
    previewToken: preview.json.previewToken,
  });
  assert.equal(staleCommit.status, 409);

  // Verify neither case was partially assigned
  const c2AfterFail = db.prepare('SELECT current_owner_id FROM cases WHERE id = ?').get(c2.id) as {
    current_owner_id: number | null;
  };
  assert.equal(c2AfterFail.current_owner_id, null);

  // Fresh preview & commit succeeds
  const preview2 = await api('POST', '/api/v1/allocations/preview', mgmtToken, {
    clientId: clientAId,
    method: 'EQUAL',
    selection: { caseIds: [c1.id, c2.id] },
    executiveIds: [empAId],
    config: {},
  });
  const commit = await api('POST', '/api/v1/allocations/commit', mgmtToken, {
    previewToken: preview2.json.previewToken,
  });
  assert.equal(commit.status, 200);
  assert.equal(commit.json.totalCases, 2);

  // Verify open ownership intervals exist with zero overlaps
  const openIntervals = db
    .prepare('SELECT * FROM case_ownership_history WHERE case_id = ? AND released_at IS NULL')
    .all(c1.id);
  assert.equal(openIntervals.length, 1);
});

test('2. Transfer Request Acceptance + Atomic Ownership Switch & Historical Preservation', async () => {
  const c1 = db.prepare("SELECT id FROM cases WHERE agreement_id = 'AGR-1001'").get() as { id: number };
  const c2 = db.prepare("SELECT id FROM cases WHERE agreement_id = 'AGR-1002'").get() as { id: number };

  // Emp A requests transfer of AGR-1001 to Emp B
  const reqTr = await api('POST', '/api/v1/transfers', empAToken, {
    caseIds: [c1.id],
    receivingEmployeeId: empBId,
    reason: 'Field coverage shift to Bhopal/zone B',
  });
  assert.equal(reqTr.status, 201);
  const transferId = reqTr.json.transferId;

  // Management cannot approve BEFORE recipient accepts
  const earlyApprove = await api('POST', `/api/v1/transfers/${transferId}/approve`, mgmtToken, {
    decision: 'APPROVE',
  });
  assert.equal(earlyApprove.status, 409);

  // Recipient Emp B accepts -> ownership still with Emp A until Management approves
  const accept = await api('POST', `/api/v1/transfers/${transferId}/respond`, empBToken, {
    decision: 'ACCEPT',
  });
  assert.equal(accept.status, 200);
  const midCase = db.prepare('SELECT current_owner_id FROM cases WHERE id = ?').get(c1.id) as {
    current_owner_id: number;
  };
  assert.equal(midCase.current_owner_id, empAId);

  // Management approves -> switches atomically, closes Emp A interval, opens Emp B interval
  const finalApprove = await api('POST', `/api/v1/transfers/${transferId}/approve`, mgmtToken, {
    decision: 'APPROVE',
  });
  assert.equal(finalApprove.status, 200);

  const afterCase = db.prepare('SELECT current_owner_id FROM cases WHERE id = ?').get(c1.id) as {
    current_owner_id: number;
  };
  assert.equal(afterCase.current_owner_id, empBId);

  const history = db
    .prepare('SELECT * FROM case_ownership_history WHERE case_id = ? ORDER BY id ASC')
    .all(c1.id) as Array<{ owner_id: number; released_at: string | null }>;
  assert.equal(history.length, 2);
  assert.equal(history[0].owner_id, empAId);
  assert.ok(history[0].released_at !== null);
  assert.equal(history[1].owner_id, empBId);
  assert.equal(history[1].released_at, null);

  // Also test Direct Reassignment on AGR-1002 -> Emp B without recipient acceptance
  const direct = await api('POST', '/api/v1/transfers/direct-reassign', mgmtToken, {
    caseIds: [c2.id],
    receivingEmployeeId: empBId,
    reason: 'Direct rebalancing',
  });
  assert.equal(direct.status, 200);
});

test('3. Payment Timestamp Parsing, Multi-Owner Historical Attribution, DAC/ECS/Special & Settlement/Rollback', async () => {
  // Missing date/time must strictly return null (never guess!)
  assert.equal(parsePaymentTimestampUtc('2026-12-10', ''), null);
  assert.equal(parsePaymentTimestampUtc('', '14:00:00'), null);

  const c1 = db.prepare("SELECT id FROM cases WHERE agreement_id = 'AGR-1001'").get() as { id: number };
  const ohRows = db
    .prepare('SELECT id, owner_id, assigned_at, released_at FROM case_ownership_history WHERE case_id = ? ORDER BY id ASC')
    .all(c1.id) as Array<{ id: number; owner_id: number; assigned_at: string; released_at: string | null }>;

  // Backdate interval 1 to 10 days ago -> 5 days ago, and interval 2 to 5 days ago -> OPEN
  const tStart1 = new Date(Date.now() - 10 * 86_400_000).toISOString();
  const tSwitch = new Date(Date.now() - 5 * 86_400_000).toISOString();
  db.prepare('UPDATE case_ownership_history SET assigned_at = ?, released_at = ? WHERE id = ?').run(
    tStart1,
    tSwitch,
    ohRows[0].id
  );
  db.prepare('UPDATE case_ownership_history SET assigned_at = ? WHERE id = ?').run(tSwitch, ohRows[1].id);

  // Payment 1 happened 7 days ago (belongs to Emp A!), Payment 2 happened 2 days ago (belongs to Emp B!)
  // Payment 3 ECS happened 2 days ago (Emp B, MUST NOT enter DAC!), Payment 4 missing ownership (20 days ago -> exception)
  const d1 = new Date(Date.now() - 7 * 86_400_000);
  const d2 = new Date(Date.now() - 2 * 86_400_000);
  const dMissing = new Date(Date.now() - 20 * 86_400_000);
  const fmtIst = (d: Date) => {
    const ist = new Date(d.getTime() + 19800_000);
    return {
      date: ist.toISOString().slice(0, 10),
      time: ist.toISOString().slice(11, 19),
    };
  };
  const p1Dt = fmtIst(d1);
  const p2Dt = fmtIst(d2);
  const pMissDt = fmtIst(dMissing);

  const payCsv = [
    'Agreement ID,Source Reference,Amount,Payment Type,Actual Payment Date,Actual Payment Time',
    `AGR-1001,REF-DAC-1,10000.00,DAC,${p1Dt.date},${p1Dt.time}`,
    `AGR-1001,REF-DAC-2,15000.00,DAC,${p2Dt.date},${p2Dt.time}`,
    `AGR-1001,REF-ECS-3,5000.00,ECS,${p2Dt.date},${p2Dt.time}`,
    `AGR-1001,REF-SPL-4,20000.00,SPECIAL,${p2Dt.date},${p2Dt.time}`,
    `AGR-1001,REF-EXC-5,3000.00,DAC,${pMissDt.date},${pMissDt.time}`,
    `AGR-1001,REF-BAD-AMT,-50.00,DAC,${p2Dt.date},${p2Dt.time}`,
  ].join('\n');

  const fdPayStrict = new FormData();
  fdPayStrict.append('clientId', String(clientAId));
  fdPayStrict.append('file', new Blob([payCsv], { type: 'text/csv' }), 'payments_strict.csv');
  const strictReject = await api('POST', '/api/v1/payments/upload', mgmtToken, fdPayStrict);
  assert.equal(strictReject.status, 400);

  const fdPay = new FormData();
  fdPay.append('clientId', String(clientAId));
  fdPay.append('skipErrors', 'true');
  fdPay.append('file', new Blob([payCsv], { type: 'text/csv' }), 'payments.csv');
  const upRes = await api('POST', '/api/v1/payments/upload', mgmtToken, fdPay);
  assert.equal(upRes.status, 201);
  assert.equal(upRes.json.validRows, 5);
  assert.equal(upRes.json.errorRows, 1); // negative amount rejected
  assert.equal(upRes.json.exceptionRows, 1); // missing ownership interval flagged

  // Duplicate source_reference upload must reject duplicate rows
  const fdDup = new FormData();
  fdDup.append('clientId', String(clientAId));
  fdDup.append(
    'file',
    new Blob(
      [
        `Agreement ID,Source Reference,Amount,Payment Type,Actual Payment Date,Actual Payment Time\nAGR-1001,REF-DAC-1,10000.00,DAC,${p1Dt.date},${p1Dt.time}`,
      ],
      { type: 'text/csv' }
    ),
    'dup.csv'
  );
  const dupRes = await api('POST', '/api/v1/payments/upload', mgmtToken, fdDup);
  assert.equal(dupRes.json.validRows, 0);
  assert.equal(dupRes.json.errorRows, 1);

  // Check historical attribution before decisions
  const tx1 = db.prepare("SELECT * FROM payment_transactions WHERE source_reference = 'REF-DAC-1'").get() as any;
  const tx2 = db.prepare("SELECT * FROM payment_transactions WHERE source_reference = 'REF-DAC-2'").get() as any;
  const tx3 = db.prepare("SELECT * FROM payment_transactions WHERE source_reference = 'REF-ECS-3'").get() as any;
  const tx4 = db.prepare("SELECT * FROM payment_transactions WHERE source_reference = 'REF-SPL-4'").get() as any;
  const tx5 = db.prepare("SELECT * FROM payment_transactions WHERE source_reference = 'REF-EXC-5'").get() as any;

  assert.equal(tx1.attributed_owner_id, empAId); // Historical Emp A!
  assert.equal(tx2.attributed_owner_id, empBId); // Current Emp B!
  assert.equal(tx5.attribution_status, 'UNATTRIBUTED_EXCEPTION');

  // Mark Paid on tx1, tx2, tx3, tx4 (and Unpaid on tx5)
  for (const id of [tx1.id, tx2.id, tx3.id, tx4.id]) {
    const dec = await api('POST', `/api/v1/payments/${id}/decision`, mgmtToken, { decision: 'PAID' });
    assert.equal(dec.status, 200);
  }
  await api('POST', `/api/v1/payments/${tx5.id}/decision`, mgmtToken, { decision: 'UNPAID' });

  // Partial payment must NEVER auto-set case_status = 'Closed Settled' or 'Already Paid'
  const c1PreSettle = db.prepare('SELECT case_status, settlement_status FROM cases WHERE id = ?').get(c1.id) as any;
  assert.equal(c1PreSettle.case_status, 'Active');
  assert.equal(c1PreSettle.settlement_status, 'PARTIALLY_PAID');

  // Reversal test: reverse tx4 SPECIAL and confirm DAC totals unaffected
  const rev = await api('POST', `/api/v1/payments/${tx4.id}/reverse`, mgmtToken, {
    reason: 'Cheque bounced',
  });
  assert.equal(rev.status, 200);

  // Confirm Full Settlement -> Closed Settled + FULLY_SETTLED + locked
  const settle = await api('POST', '/api/v1/payments/settlements/confirm', mgmtToken, {
    caseId: c1.id,
    remarks: 'Confirmed full closure',
  });
  assert.equal(settle.status, 200);
  const c1Settled = db.prepare('SELECT case_status, settlement_status, is_locked FROM cases WHERE id = ?').get(c1.id) as any;
  assert.equal(c1Settled.case_status, 'Closed Settled');
  assert.equal(c1Settled.settlement_status, 'FULLY_SETTLED');
  assert.equal(c1Settled.is_locked, 1);

  // Assign Rollback on settled case -> must preserve original DAC credit for Emp A & Emp B
  const rb = await api('POST', '/api/v1/rollback/assign', mgmtToken, {
    caseId: c1.id,
    rollbackExecutiveId: empAId,
    remarks: 'Post-settlement document check',
  });
  assert.equal(rb.status, 201);

  const empADash = await api('GET', '/api/v1/dashboard/employee', empAToken);
  assert.equal(empADash.json.kpis.myDacCollectionPaise, 10000_00);
  assert.equal(empADash.json.kpis.myRollbackCases, 1);

  const empBDash = await api('GET', '/api/v1/dashboard/employee', empBToken);
  assert.equal(empBDash.json.kpis.myDacCollectionPaise, 15000_00);
  assert.equal(empBDash.json.kpis.myEcsPaise, 5000_00); // ECS separated from DAC!
  assert.equal(empBDash.json.kpis.mySpecialPaise, 0); // Reversed tx4 excluded!
});

test('4. Release Workflow, Rejection, Ready-to-Assign Pool & Restricted Exclusions', async () => {
  const c2 = db.prepare("SELECT id FROM cases WHERE agreement_id = 'AGR-1002'").get() as { id: number };
  const c1 = db.prepare("SELECT id FROM cases WHERE agreement_id = 'AGR-1001'").get() as { id: number };

  // Emp B submits release request for AGR-1002
  const rr1 = await api('POST', '/api/v1/releases', empBToken, {
    caseIds: [c2.id],
    releaseReason: 'Customer not contactable',
    lastFeedback: 'Switched off 3 days',
    remarks: 'Needs pool shuffle',
  });
  assert.equal(rr1.status, 201);

  // Management rejects first -> returns to Active with Emp B
  const rej = await api('POST', `/api/v1/releases/${rr1.json.requestIds[0]}/review`, mgmtToken, {
    decision: 'REJECT',
    reviewRemarks: 'Try field visit first',
  });
  assert.equal(rej.status, 200);
  const c2AfterRej = db.prepare('SELECT current_owner_id, case_status FROM cases WHERE id = ?').get(c2.id) as any;
  assert.equal(c2AfterRej.current_owner_id, empBId);
  assert.equal(c2AfterRej.case_status, 'Active');

  // Re-submit & Approve -> moves to Ready to Assign & clears owner while keeping release history
  const rr2 = await api('POST', '/api/v1/releases', empBToken, {
    caseIds: [c2.id],
    releaseReason: 'Customer shifted',
    lastFeedback: 'House locked',
    remarks: 'Neighbors confirmed shift',
  });
  const appv = await api('POST', `/api/v1/releases/${rr2.json.requestIds[0]}/review`, mgmtToken, {
    decision: 'APPROVE',
    reviewRemarks: 'Approved for pool',
  });
  assert.equal(appv.status, 200);

  const pool = await api('GET', `/api/v1/releases/ready-pool?clientId=${clientAId}`, mgmtToken);
  assert.equal(pool.status, 200);
  const poolAggs = (pool.json.rows as Array<{ agreement_id: string }>).map((r) => r.agreement_id);
  assert.ok(poolAggs.includes('AGR-1002'));
  assert.ok(!poolAggs.includes('AGR-1001')); // Settled/Rollback case strictly excluded!

  // Check historical release record exists
  const relHist = db.prepare('SELECT * FROM case_release_history WHERE case_id = ?').all(c2.id) as any[];
  assert.equal(relHist.length, 1);
  assert.equal(relHist[0].previous_owner_id, empBId);

  // Confirm locked/rollback c1 cannot be released
  const badRel = await api('POST', '/api/v1/releases', empAToken, {
    caseIds: [c1.id],
    releaseReason: 'Other',
    lastFeedback: 'test',
    remarks: 'test',
  });
  assert.equal(badRel.status, 400);
});

test('5. Security & Strict 2-Role RBAC Enforcement', async () => {
  const cB = db.prepare("SELECT id FROM cases WHERE agreement_id = 'AGR-B999'").get() as { id: number };
  const c2 = db.prepare("SELECT id FROM cases WHERE agreement_id = 'AGR-1002'").get() as { id: number };

  // Emp A cannot access Client B cases
  const unauthClient = await api('GET', `/api/v1/cases?clientId=${clientBId}`, empAToken);
  assert.equal(unauthClient.status, 403);

  const unauthCase = await api('GET', `/api/v1/cases/${cB.id}`, empAToken);
  assert.equal(unauthCase.status, 403);

  // Emp A cannot inspect Ready-to-Assign case c2 owned by nobody
  const unauthPoolCase = await api('GET', `/api/v1/cases/${c2.id}`, empAToken);
  assert.equal(unauthPoolCase.status, 403);

  // Emp A cannot make Paid/Unpaid financial decision
  const tx1 = db.prepare("SELECT id FROM payment_transactions WHERE source_reference = 'REF-DAC-1'").get() as { id: number };
  const empPayDec = await api('POST', `/api/v1/payments/${tx1.id}/decision`, empAToken, {
    decision: 'UNPAID',
  });
  assert.equal(empPayDec.status, 403);

  // Emp A cannot approve releases or access management dashboard/reports
  const empRelApp = await api('POST', '/api/v1/releases/1/review', empAToken, { decision: 'APPROVE' });
  assert.equal(empRelApp.status, 403);

  const empMgmtDash = await api('GET', '/api/v1/dashboard/management', empAToken);
  assert.equal(empMgmtDash.status, 403);

  const empReports = await api('GET', '/api/v1/reports/city_allocation', empAToken);
  assert.equal(empReports.status, 403);
});

test('6. Reporting & POS Non-Double-Counting Reconciliation', async () => {
  // AGR-1001 has 5 payment rows (2 Paid DAC, 1 Paid ECS, 1 Reversed SPECIAL, 1 Unpaid DAC)
  // Client A has 4 unique cases totaling 100k + 200k + 150k + 80k = 530,000 INR = 53,000,000 paise.
  const dash = await api('GET', `/api/v1/dashboard/management?clientId=${clientAId}`, mgmtToken);
  assert.equal(dash.status, 200);
  const k = dash.json.kpis;

  assert.equal(k.totalCases, 4);
  assert.equal(k.totalPosPaise, 530000_00); // Exact unique sum — NOT 5x multiplied!
  assert.equal(k.assignedCases + k.unassignedCases, k.totalCases);
  assert.equal(k.assignedPosPaise + k.unassignedPosPaise, k.totalPosPaise);
  assert.equal(
    k.fullySettledCases + k.partiallyPaidCases + k.pendingSettlementReviewCases + k.unpaidCases,
    k.totalCases
  );
  assert.equal(
    k.fullySettledPosPaise + k.partiallyPaidPosPaise + k.pendingSettlementReviewPosPaise + k.unpaidPosPaise,
    k.totalPosPaise
  );
  assert.equal(k.totalDacPaise, 25000_00); // 10k + 15k Paid DAC only
  assert.equal(k.totalEcsPaise, 5000_00);
  assert.equal(k.totalSpecialPaise, 0); // Reversed

  // Executive selector cleared when Unassigned selected -> returns unassigned breakdown cleanly
  const unDash = await api(
    'GET',
    `/api/v1/dashboard/management?clientId=${clientAId}&assignedState=UNASSIGNED&executiveId=${empAId}`,
    mgmtToken
  );
  assert.equal(unDash.json.facets.executives.length, 0);
  assert.equal(unDash.json.kpis.totalCases, k.unassignedCases);

  // Test all 22 reports execute cleanly without SQL errors
  const catalog = await api('GET', '/api/v1/reports/catalog', mgmtToken);
  assert.equal(catalog.json.reports.length, 22);
  for (const r of catalog.json.reports as Array<{ key: string }>) {
    const rep = await api('GET', `/api/v1/reports/${r.key}?clientId=${clientAId}`, mgmtToken);
    assert.equal(rep.status, 200, `Report ${r.key} failed`);
  }

  // Test City + Bucket Collection report also preserves unique POS without payment-join inflation
  const cbRep = await api('GET', `/api/v1/reports/city_bucket_collection?clientId=${clientAId}`, mgmtToken);
  const sumPos = (cbRep.json.rows as Array<{ pos_paise: number }>).reduce((a, b) => a + b.pos_paise, 0);
  assert.equal(sumPos, 530000_00);

  // Test Intelligence API
  const intel = await api('GET', `/api/v1/reports/intelligence?clientId=${clientAId}`, mgmtToken);
  assert.equal(intel.status, 200);
  assert.ok(Array.isArray(intel.json.insights) && intel.json.insights.length > 0);
});
