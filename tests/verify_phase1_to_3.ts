import assert from 'node:assert/strict';
import test from 'node:test';
import { parseAmountToPaise } from '../server/db.ts';
import {
  runSmartAllocationEngine,
  type CandidateCase,
  type CandidateExecutive,
} from '../server/services/allocationEngine.ts';

function makeCases(count: number): CandidateCase[] {
  const cities = ['Indore', 'Bhopal', 'Pune'];
  const buckets = ['B1', 'B2', 'B3'];
  return Array.from({ length: count }, (_, i) => ({
    id: i + 1,
    agreement_id: `AGR${1000 + i}`,
    customer_name: `Customer ${i + 1}`,
    city: cities[i % cities.length],
    bucket: buckets[i % buckets.length],
    emi_amount_paise: (5000 + i * 500) * 100,
    principal_outstanding_paise: (50000 + i * 15000) * 100,
    approximate_foreclosure_amount_paise: (55000 + i * 15000) * 100,
    case_age_days: 10 + i * 5,
    current_owner_id: null,
    current_owner_name: null,
    case_status: 'Unassigned',
    settlement_status: 'UNPAID',
    is_locked: 0,
    version: 1,
  }));
}

function makeExecs(): CandidateExecutive[] {
  return [
    {
      id: 101,
      name: 'Rahul',
      email: 'rahul@test.local',
      city: 'Indore',
      current_active_cases: 10,
      current_active_pos_paise: 100_000_00,
      max_active_cases: 25,
      max_active_pos_paise: 50_000_000_00,
      default_weight: 1.0,
      eligible_cities: ['Indore', 'Bhopal'],
      eligible_buckets: ['B1', 'B2', 'B3'],
    },
    {
      id: 102,
      name: 'Amit',
      email: 'amit@test.local',
      city: 'Pune',
      current_active_cases: 5,
      current_active_pos_paise: 50_000_00,
      max_active_cases: 25,
      max_active_pos_paise: 50_000_000_00,
      default_weight: 1.5,
      eligible_cities: ['Pune', 'Indore'],
      eligible_buckets: ['B1', 'B2', 'B3'],
    },
    {
      id: 103,
      name: 'Priya',
      email: 'priya@test.local',
      city: 'Bhopal',
      current_active_cases: 0,
      current_active_pos_paise: 0,
      max_active_cases: 25,
      max_active_pos_paise: 50_000_000_00,
      default_weight: 0.5,
      eligible_cities: ['Bhopal', 'Pune'],
      eligible_buckets: ['B1', 'B2', 'B3'],
    },
  ];
}

test('parseAmountToPaise converts decimal strings without float drift', () => {
  assert.equal(parseAmountToPaise('15420.50'), 1542050);
  assert.equal(parseAmountToPaise('₹1,85,400.00'), 18540000);
  assert.equal(parseAmountToPaise('invalid'), null);
  assert.equal(parseAmountToPaise('-100'), null);
});

test('Equal, Round Robin, ABC Ratio, Weighted, and Custom algorithms allocate deterministically', () => {
  const cases = makeCases(12);
  const execs = makeExecs();

  const eq = runSmartAllocationEngine('EQUAL', cases, execs, {});
  assert.equal(eq.assignedCount, 12);
  assert.deepEqual(
    eq.perExecutive.map((e) => e.addedCases),
    [4, 4, 4]
  );

  const rr = runSmartAllocationEngine('ROUND_ROBIN', cases, execs, { startExecutiveId: 102 });
  assert.equal(rr.assignments[0].newOwnerId, 102);
  assert.equal(rr.assignments[1].newOwnerId, 103);
  assert.equal(rr.assignments[2].newOwnerId, 101);

  assert.throws(() =>
    runSmartAllocationEngine('ABC_RATIO', cases, execs, { ratios: { 101: 50, 102: 30, 103: 10 } })
  );
  const abc = runSmartAllocationEngine('ABC_RATIO', cases, execs, {
    ratios: { 101: 50, 102: 25, 103: 25 },
  });
  assert.deepEqual(
    abc.perExecutive.map((e) => e.addedCases),
    [6, 3, 3]
  );

  const weighted = runSmartAllocationEngine('WEIGHTED', cases, execs, {
    weights: { 101: 1.0, 102: 1.5, 103: 0.5 },
  });
  assert.deepEqual(
    weighted.perExecutive.map((e) => e.addedCases),
    [4, 6, 2]
  );

  const custom = runSmartAllocationEngine('CUSTOM', cases, execs, {
    customMode: 'COUNT',
    customCounts: { 101: 2, 102: 7, 103: 3 },
  });
  assert.deepEqual(
    custom.perExecutive.map((e) => e.addedCases),
    [2, 7, 3]
  );
});

test('Lower/Middle/Upper, POS Balanced, Random Shuffle seed reproducibility, Bucket, City, Capacity & Hybrid', () => {
  const cases = makeCases(12);
  const execs = makeExecs();

  const lmu = runSmartAllocationEngine('LOWER_MIDDLE_UPPER', cases, execs, {
    lmuMetric: 'POS',
    lmuMode: 'QUANTILE',
  });
  assert.equal(lmu.tierDistribution.length, 3);
  assert.equal(lmu.assignedCount, 12);

  const posBalTotal = runSmartAllocationEngine('POS_BALANCED', cases, execs, {
    balanceMode: 'TOTAL_WORKLOAD',
  });
  assert.equal(posBalTotal.assignedCount, 12);
  assert.ok(posBalTotal.posImbalanceSpreadPaise <= 30000_00);

  const posBalBatch = runSmartAllocationEngine('POS_BALANCED', cases, execs, {
    balanceMode: 'BATCH_ONLY',
  });
  const addedVals = posBalBatch.perExecutive.map((e) => e.addedPosPaise);
  assert.ok(Math.max(...addedVals) - Math.min(...addedVals) <= 30000_00);

  const sh1 = runSmartAllocationEngine('RANDOM_SHUFFLE', cases, execs, { seed: 'audit-seed-42' });
  const sh2 = runSmartAllocationEngine('RANDOM_SHUFFLE', cases, execs, { seed: 'audit-seed-42' });
  assert.deepEqual(
    sh1.assignments.map((a) => `${a.agreementId}:${a.newOwnerId}`),
    sh2.assignments.map((a) => `${a.agreementId}:${a.newOwnerId}`)
  );

  const bucketWise = runSmartAllocationEngine('BUCKET_WISE', cases, execs, {});
  assert.equal(bucketWise.assignedCount, 12);

  const cityWise = runSmartAllocationEngine('CITY_WISE', cases, execs, { allowCityFallback: false });
  assert.equal(cityWise.assignedCount, 12);
  for (const a of cityWise.assignments) {
    const exec = execs.find((e) => e.id === a.newOwnerId)!;
    assert.ok(exec.eligible_cities.includes(a.city!));
  }

  const tightExecs = execs.map((e) => ({ ...e, current_active_cases: 23, max_active_cases: 25 }));
  const capBased = runSmartAllocationEngine('CAPACITY_BASED', cases, tightExecs, {});
  assert.equal(capBased.assignedCount, 6);
  assert.equal(capBased.unassignedCount, 6);

  const hybrid = runSmartAllocationEngine('HYBRID', cases, execs, {
    hybridStages: {
      groupByBucket: true,
      respectCityEligibility: true,
      innerMethod: 'POS_BALANCED',
      respectCapacity: true,
    },
  });
  assert.equal(hybrid.assignedCount, 12);
});

test('Excludes settled, locked, and release-requested cases', () => {
  const cases = makeCases(4);
  cases[0].case_status = 'Closed Settled';
  cases[0].settlement_status = 'FULLY_SETTLED';
  cases[1].case_status = 'Release Requested';
  cases[2].is_locked = 1;

  const res = runSmartAllocationEngine('EQUAL', cases, makeExecs(), {});
  assert.equal(res.assignedCount, 1);
  assert.equal(res.excludedCases.length, 3);
});
