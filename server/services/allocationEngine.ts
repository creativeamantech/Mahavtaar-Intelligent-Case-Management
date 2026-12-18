import crypto from 'node:crypto';
import { parseAmountToPaise } from '../db.ts';

export type AllocationMethod =
  | 'EQUAL'
  | 'ROUND_ROBIN'
  | 'ABC_RATIO'
  | 'LOWER_MIDDLE_UPPER'
  | 'POS_BALANCED'
  | 'WEIGHTED'
  | 'RANDOM_SHUFFLE'
  | 'BUCKET_WISE'
  | 'CITY_WISE'
  | 'CAPACITY_BASED'
  | 'CUSTOM'
  | 'HYBRID';

export interface CandidateCase {
  id: number;
  agreement_id: string;
  customer_name: string;
  city: string | null;
  bucket: string | null;
  emi_amount_paise: number;
  principal_outstanding_paise: number;
  approximate_foreclosure_amount_paise: number;
  case_age_days: number;
  current_owner_id: number | null;
  current_owner_name: string | null;
  case_status: string;
  settlement_status: string;
  is_locked: number;
  version: number;
}

export interface CandidateExecutive {
  id: number;
  name: string;
  email: string;
  city: string | null;
  current_active_cases: number;
  current_active_pos_paise: number;
  max_active_cases: number;
  max_active_pos_paise: number;
  default_weight: number;
  eligible_cities: string[];
  eligible_buckets: string[];
}

export interface AllocationConfig {
  allowReassign?: boolean;
  overrideCapacity?: boolean;
  startExecutiveId?: number;
  remainderRule?: 'LARGEST_REMAINDER' | 'ROUND_ROBIN' | 'FIRST_EXEC' | 'HIGHEST_WEIGHT';
  ratios?: Record<number, number>;
  weights?: Record<number, number>;
  customCounts?: Record<number, number>;
  customMode?: 'COUNT' | 'PERCENT';
  lmuMetric?: 'POS' | 'EMI' | 'FORECLOSURE' | 'CASE_AGE';
  lmuMode?: 'QUANTILE' | 'VALUE_RANGE';
  lmuLowerMax?: number;
  lmuMiddleMax?: number;
  tierExecutives?: {
    LOWER?: number[];
    MIDDLE?: number[];
    UPPER?: number[];
  };
  balanceMode?: 'BATCH_ONLY' | 'TOTAL_WORKLOAD';
  seed?: string;
  respectCapacityInShuffle?: boolean;
  cityRules?: Record<string, number[]>;
  cityMode?: 'EQUAL' | 'WEIGHTED';
  cityWeights?: Record<string, Record<number, number>>;
  allowCityFallback?: boolean;
  bucketRules?: Record<string, number[]>;
  bucketMode?: 'EQUAL' | 'WEIGHTED';
  bucketWeights?: Record<string, Record<number, number>>;
  allowBucketFallback?: boolean;
  hybridStages?: {
    groupByBucket?: boolean;
    respectCityEligibility?: boolean;
    innerMethod?: 'POS_BALANCED' | 'EQUAL' | 'WEIGHTED' | 'ROUND_ROBIN';
    respectCapacity?: boolean;
    remainderFallback?: 'ROUND_ROBIN' | 'NONE';
  };
}

export interface PlannedAssignment {
  caseId: number;
  agreementId: string;
  customerName: string;
  city: string | null;
  bucket: string | null;
  posPaise: number;
  previousOwnerId: number | null;
  previousOwnerName: string | null;
  newOwnerId: number;
  newOwnerName: string;
  metricTier: 'LOWER' | 'MIDDLE' | 'UPPER' | null;
  version: number;
}

export interface ExcludedCase {
  caseId: number;
  agreementId: string;
  reason: string;
  posPaise: number;
}

export interface ExecutiveProjection {
  executiveId: number;
  name: string;
  currentCases: number;
  currentPosPaise: number;
  addedCases: number;
  addedPosPaise: number;
  projectedCases: number;
  projectedPosPaise: number;
  maxCases: number;
  maxPosPaise: number;
  capacityViolation: boolean;
}

export interface AllocationPreviewOutput {
  method: AllocationMethod;
  resolvedSeed?: string;
  totalSelectedCases: number;
  totalSelectedPosPaise: number;
  eligibleCasesCount: number;
  assignedCount: number;
  assignedPosPaise: number;
  unassignedCount: number;
  assignments: PlannedAssignment[];
  excludedCases: ExcludedCase[];
  perExecutive: ExecutiveProjection[];
  bucketDistribution: Array<{ bucket: string; count: number; posPaise: number }>;
  cityDistribution: Array<{ city: string; count: number; posPaise: number }>;
  tierDistribution: Array<{ tier: string; count: number; posPaise: number }>;
  posImbalanceSpreadPaise: number;
  capacityViolationsCount: number;
  warnings: string[];
}

function deterministicRng(seedStr: string): () => number {
  let state = BigInt('0x' + crypto.createHash('sha256').update(seedStr).digest('hex').slice(0, 16));
  const mask = (1n << 64n) - 1n;
  return () => {
    state ^= (state << 13n) & mask;
    state ^= state >> 7n;
    state ^= (state << 17n) & mask;
    return Number(state & 0xffffffffn) / 0x100000000;
  };
}

function getMetricValue(c: CandidateCase, metric: AllocationConfig['lmuMetric']): number {
  switch (metric) {
    case 'EMI':
      return c.emi_amount_paise;
    case 'FORECLOSURE':
      return c.approximate_foreclosure_amount_paise;
    case 'CASE_AGE':
      return c.case_age_days;
    case 'POS':
    default:
      return c.principal_outstanding_paise;
  }
}

function computeQuotasWithRemainder(
  total: number,
  shares: number[],
  executives: CandidateExecutive[],
  rule: AllocationConfig['remainderRule'] = 'LARGEST_REMAINDER'
): number[] {
  const sum = shares.reduce((a, b) => a + b, 0);
  if (sum <= 0 || total <= 0) return shares.map(() => 0);

  const exact = shares.map((s) => (s / sum) * total);
  const floors = exact.map((e) => Math.floor(e));
  let remainder = total - floors.reduce((a, b) => a + b, 0);

  if (remainder <= 0) return floors;

  if (rule === 'FIRST_EXEC') {
    floors[0] += remainder;
    return floors;
  }

  if (rule === 'ROUND_ROBIN') {
    for (let i = 0; i < executives.length && remainder > 0; i++) {
      floors[i % executives.length] += 1;
      remainder -= 1;
    }
    return floors;
  }

  if (rule === 'HIGHEST_WEIGHT') {
    const order = executives
      .map((ex, idx) => ({ idx, weight: ex.default_weight || 1, share: shares[idx] }))
      .sort((a, b) => b.weight - a.weight || b.share - a.share || a.idx - b.idx);
    for (let i = 0; i < order.length && remainder > 0; i++) {
      floors[order[i].idx] += 1;
      remainder -= 1;
    }
    return floors;
  }

  const order = exact
    .map((e, idx) => ({ idx, frac: e - floors[idx] }))
    .sort((a, b) => b.frac - a.frac || a.idx - b.idx);

  for (let i = 0; i < order.length && remainder > 0; i++) {
    floors[order[i].idx] += 1;
    remainder -= 1;
  }
  return floors;
}

export function runSmartAllocationEngine(
  method: AllocationMethod,
  allSelectedCases: CandidateCase[],
  executives: CandidateExecutive[],
  config: AllocationConfig
): AllocationPreviewOutput {
  if (executives.length === 0) {
    throw new Error('At least one active executive must be selected.');
  }

  const allowReassign = Boolean(config.allowReassign);
  const overrideCapacity = Boolean(config.overrideCapacity);
  const warnings: string[] = [];

  const eligibleCases: CandidateCase[] = [];
  const excludedCases: ExcludedCase[] = [];

  for (const c of allSelectedCases) {
    if (c.case_status === 'Closed Settled' || c.settlement_status === 'FULLY_SETTLED') {
      excludedCases.push({
        caseId: c.id,
        agreementId: c.agreement_id,
        reason: 'Case is already closed & settled (FULLY_SETTLED)',
        posPaise: c.principal_outstanding_paise,
      });
      continue;
    }
    if (c.case_status === 'Rollback Assigned' || c.case_status === 'Rollback Closed' || c.is_locked) {
      excludedCases.push({
        caseId: c.id,
        agreementId: c.agreement_id,
        reason: 'Case is locked or under Rollback workflow',
        posPaise: c.principal_outstanding_paise,
      });
      continue;
    }
    if (c.case_status === 'Release Requested') {
      excludedCases.push({
        caseId: c.id,
        agreementId: c.agreement_id,
        reason: 'Pending release approval',
        posPaise: c.principal_outstanding_paise,
      });
      continue;
    }
    if (c.case_status === 'Restricted / Under Review') {
      excludedCases.push({
        caseId: c.id,
        agreementId: c.agreement_id,
        reason: 'Restricted / Under Review',
        posPaise: c.principal_outstanding_paise,
      });
      continue;
    }
    if (!allowReassign && c.current_owner_id !== null) {
      excludedCases.push({
        caseId: c.id,
        agreementId: c.agreement_id,
        reason: `Already assigned to ${c.current_owner_name || 'executive'} (enable Reassign to include)`,
        posPaise: c.principal_outstanding_paise,
      });
      continue;
    }
    eligibleCases.push(c);
  }

  // Track mutable projection per executive
  const stateMap = new Map<
    number,
    {
      exec: CandidateExecutive;
      addedCases: number;
      addedPosPaise: number;
    }
  >();
  for (const ex of executives) {
    stateMap.set(ex.id, { exec: ex, addedCases: 0, addedPosPaise: 0 });
  }

  const canTakeMore = (execId: number, posPaise: number, enforceCap: boolean): boolean => {
    if (!enforceCap || overrideCapacity) return true;
    const st = stateMap.get(execId);
    if (!st) return false;
    const nextCases = st.exec.current_active_cases + st.addedCases + 1;
    const nextPos = st.exec.current_active_pos_paise + st.addedPosPaise + posPaise;
    return nextCases <= st.exec.max_active_cases && nextPos <= st.exec.max_active_pos_paise;
  };

  const assignments: PlannedAssignment[] = [];
  const assignCase = (
    c: CandidateCase,
    execId: number,
    tier: 'LOWER' | 'MIDDLE' | 'UPPER' | null = null
  ) => {
    const st = stateMap.get(execId)!;
    st.addedCases += 1;
    st.addedPosPaise += c.principal_outstanding_paise;
    assignments.push({
      caseId: c.id,
      agreementId: c.agreement_id,
      customerName: c.customer_name,
      city: c.city,
      bucket: c.bucket,
      posPaise: c.principal_outstanding_paise,
      previousOwnerId: c.current_owner_id,
      previousOwnerName: c.current_owner_name,
      newOwnerId: st.exec.id,
      newOwnerName: st.exec.name,
      metricTier: tier,
      version: c.version,
    });
  };

  const distributeEqual = (
    casesList: CandidateCase[],
    pool: CandidateExecutive[],
    tier: PlannedAssignment['metricTier'] = null,
    enforceCap = !overrideCapacity
  ) => {
    if (pool.length === 0 || casesList.length === 0) return;
    let idx = 0;
    for (const c of casesList) {
      let chosen: CandidateExecutive | null = null;
      for (let attempt = 0; attempt < pool.length; attempt++) {
        const cand = pool[(idx + attempt) % pool.length];
        if (canTakeMore(cand.id, c.principal_outstanding_paise, enforceCap)) {
          chosen = cand;
          idx = (idx + attempt + 1) % pool.length;
          break;
        }
      }
      if (!chosen) {
        excludedCases.push({
          caseId: c.id,
          agreementId: c.agreement_id,
          reason: 'All selected executives reached capacity limit',
          posPaise: c.principal_outstanding_paise,
        });
      } else {
        assignCase(c, chosen.id, tier);
      }
    }
  };

  const distributeByQuotas = (
    casesList: CandidateCase[],
    pool: CandidateExecutive[],
    quotas: number[],
    tier: PlannedAssignment['metricTier'] = null,
    enforceCap = !overrideCapacity
  ) => {
    let cursor = 0;
    const overflow: CandidateCase[] = [];
    pool.forEach((ex, i) => {
      for (let k = 0; k < quotas[i] && cursor < casesList.length; k++) {
        const c = casesList[cursor];
        if (canTakeMore(ex.id, c.principal_outstanding_paise, enforceCap)) {
          assignCase(c, ex.id, tier);
        } else {
          overflow.push(c);
        }
        cursor += 1;
      }
    });
    if (overflow.length > 0) {
      warnings.push(`${overflow.length} case(s) exceeded primary executive capacity quota and were re-evaluated across remaining pool capacity.`);
      for (const c of overflow) {
        const fallback = pool.find((f) => canTakeMore(f.id, c.principal_outstanding_paise, enforceCap));
        if (fallback) {
          assignCase(c, fallback.id, tier);
        } else {
          excludedCases.push({
            caseId: c.id,
            agreementId: c.agreement_id,
            reason: 'All selected executives reached capacity limit',
            posPaise: c.principal_outstanding_paise,
          });
        }
      }
    }
  };

  const distributePosBalanced = (
    casesList: CandidateCase[],
    pool: CandidateExecutive[],
    enforceCap: boolean,
    tier: PlannedAssignment['metricTier'] = null
  ) => {
    const sorted = [...casesList].sort(
      (a, b) => b.principal_outstanding_paise - a.principal_outstanding_paise || a.id - b.id
    );
    const totalWorkloadMode = config.balanceMode !== 'BATCH_ONLY';

    for (const c of sorted) {
      const candidates = pool
        .filter((ex) => canTakeMore(ex.id, c.principal_outstanding_paise, enforceCap))
        .sort((a, b) => {
          const sa = stateMap.get(a.id)!;
          const sb = stateMap.get(b.id)!;
          const posA = (totalWorkloadMode ? a.current_active_pos_paise : 0) + sa.addedPosPaise;
          const posB = (totalWorkloadMode ? b.current_active_pos_paise : 0) + sb.addedPosPaise;
          return posA - posB || sa.addedCases - sb.addedCases || a.id - b.id;
        });

      if (candidates.length === 0) {
        excludedCases.push({
          caseId: c.id,
          agreementId: c.agreement_id,
          reason: 'All selected executives reached capacity limit',
          posPaise: c.principal_outstanding_paise,
        });
      } else {
        assignCase(c, candidates[0].id, tier);
      }
    }
  };

  let resolvedSeed: string | undefined;

  switch (method) {
    case 'EQUAL': {
      const rule = config.remainderRule || 'ROUND_ROBIN';
      if (rule === 'ROUND_ROBIN') {
        distributeEqual(eligibleCases, executives);
      } else {
        const quotas = computeQuotasWithRemainder(
          eligibleCases.length,
          executives.map(() => 1),
          executives,
          rule
        );
        distributeByQuotas(eligibleCases, executives, quotas);
      }
      break;
    }

    case 'ROUND_ROBIN': {
      let startIdx = 0;
      if (config.startExecutiveId) {
        const found = executives.findIndex((e) => e.id === config.startExecutiveId);
        if (found >= 0) startIdx = found;
      }
      const rotated = [...executives.slice(startIdx), ...executives.slice(0, startIdx)];
      distributeEqual(eligibleCases, rotated);
      break;
    }

    case 'ABC_RATIO': {
      const shares = executives.map((e) => Number(config.ratios?.[e.id] ?? 0));
      const sum = shares.reduce((a, b) => a + b, 0);
      if (Math.abs(sum - 100) > 0.05) {
        throw new Error(`ABC ratios must total 100% (currently ${sum.toFixed(2)}%).`);
      }
      const quotas = computeQuotasWithRemainder(
        eligibleCases.length,
        shares,
        executives,
        config.remainderRule || 'LARGEST_REMAINDER'
      );
      distributeByQuotas(eligibleCases, executives, quotas);
      break;
    }

    case 'LOWER_MIDDLE_UPPER': {
      const metric = config.lmuMetric || 'POS';
      const mode = config.lmuMode || 'QUANTILE';
      const sorted = [...eligibleCases].sort(
        (a, b) => getMetricValue(a, metric) - getMetricValue(b, metric) || a.id - b.id
      );

      const lowerCases: CandidateCase[] = [];
      const middleCases: CandidateCase[] = [];
      const upperCases: CandidateCase[] = [];

      if (mode === 'VALUE_RANGE') {
        const lowerMax =
          metric === 'CASE_AGE'
            ? Math.round(Number(config.lmuLowerMax ?? 50000))
            : parseAmountToPaise(config.lmuLowerMax ?? 50000);
        const middleMax =
          metric === 'CASE_AGE'
            ? Math.round(Number(config.lmuMiddleMax ?? 150000))
            : parseAmountToPaise(config.lmuMiddleMax ?? 150000);
        if (lowerMax === null || middleMax === null || !Number.isFinite(lowerMax) || !Number.isFinite(middleMax)) {
          throw new Error('Tier threshold must be a valid non-negative value with up to 2 decimal places.');
        }
        if (middleMax < lowerMax) {
          throw new Error('Middle tier upper threshold must be greater than or equal to Lower tier threshold.');
        }
        for (const c of sorted) {
          const v = getMetricValue(c, metric);
          if (v <= lowerMax) lowerCases.push(c);
          else if (v <= middleMax) middleCases.push(c);
          else upperCases.push(c);
        }
      } else {
        const n = sorted.length;
        const cut1 = Math.ceil(n / 3);
        const cut2 = Math.ceil((2 * n) / 3);
        sorted.forEach((c, idx) => {
          if (idx < cut1) lowerCases.push(c);
          else if (idx < cut2) middleCases.push(c);
          else upperCases.push(c);
        });
      }

      const tierMap: Array<['LOWER' | 'MIDDLE' | 'UPPER', CandidateCase[]]> = [
        ['LOWER', lowerCases],
        ['MIDDLE', middleCases],
        ['UPPER', upperCases],
      ];

      for (const [tier, list] of tierMap) {
        const customIds = config.tierExecutives?.[tier];
        const pool =
          customIds && customIds.length > 0
            ? executives.filter((e) => customIds.includes(e.id))
            : executives;
        if (pool.length === 0 && list.length > 0) {
          for (const c of list) {
            excludedCases.push({
              caseId: c.id,
              agreementId: c.agreement_id,
              reason: `No executive assigned for ${tier} metric tier`,
              posPaise: c.principal_outstanding_paise,
            });
          }
        } else {
          distributeEqual(list, pool, tier);
        }
      }
      break;
    }

    case 'POS_BALANCED': {
      distributePosBalanced(eligibleCases, executives, !overrideCapacity);
      break;
    }

    case 'WEIGHTED': {
      const weights = executives.map((e) => Math.max(0.01, Number(config.weights?.[e.id] ?? e.default_weight ?? 1)));
      const quotas = computeQuotasWithRemainder(
        eligibleCases.length,
        weights,
        executives,
        config.remainderRule || 'LARGEST_REMAINDER'
      );
      distributeByQuotas(eligibleCases, executives, quotas);
      break;
    }

    case 'RANDOM_SHUFFLE': {
      resolvedSeed = config.seed && config.seed.trim() ? config.seed.trim() : crypto.randomBytes(6).toString('hex');
      const rng = deterministicRng(resolvedSeed);
      const shuffled = [...eligibleCases];
      for (let i = shuffled.length - 1; i > 0; i--) {
        const j = Math.floor(rng() * (i + 1));
        [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
      }
      const enforceCap = !overrideCapacity || Boolean(config.respectCapacityInShuffle);
      let idx = 0;
      for (const c of shuffled) {
        let chosen: CandidateExecutive | null = null;
        for (let attempt = 0; attempt < executives.length; attempt++) {
          const cand = executives[(idx + attempt) % executives.length];
          if (canTakeMore(cand.id, c.principal_outstanding_paise, enforceCap)) {
            chosen = cand;
            idx = (idx + attempt + 1) % executives.length;
            break;
          }
        }
        if (!chosen) {
          excludedCases.push({
            caseId: c.id,
            agreementId: c.agreement_id,
            reason: 'Executive capacity reached during shuffle',
            posPaise: c.principal_outstanding_paise,
          });
        } else {
          assignCase(c, chosen.id);
        }
      }
      break;
    }

    case 'BUCKET_WISE': {
      const groups = new Map<string, CandidateCase[]>();
      for (const c of eligibleCases) {
        const b = c.bucket || 'Unspecified';
        const arr = groups.get(b) ?? [];
        arr.push(c);
        groups.set(b, arr);
      }
      for (const [bucket, groupCases] of groups.entries()) {
        const explicitRuleIds = config.bucketRules?.[bucket];
        let bucketPool =
          explicitRuleIds && explicitRuleIds.length > 0
            ? executives.filter((e) => explicitRuleIds.includes(e.id))
            : executives.filter((ex) => ex.eligible_buckets.length === 0 || ex.eligible_buckets.includes(bucket));

        if (bucketPool.length === 0 && config.allowBucketFallback !== false) {
          bucketPool = executives;
          warnings.push(`No executive had explicit eligibility for bucket "${bucket}"; distributed across all selected executives.`);
        }

        if (bucketPool.length === 0) {
          for (const c of groupCases) {
            excludedCases.push({
              caseId: c.id,
              agreementId: c.agreement_id,
              reason: `No eligible executive configured for bucket "${bucket}"`,
              posPaise: c.principal_outstanding_paise,
            });
          }
        } else if (config.bucketMode === 'WEIGHTED') {
          const weights = bucketPool.map((ex) =>
            Math.max(0.01, Number(config.bucketWeights?.[bucket]?.[ex.id] ?? config.weights?.[ex.id] ?? ex.default_weight ?? 1))
          );
          const quotas = computeQuotasWithRemainder(
            groupCases.length,
            weights,
            bucketPool,
            config.remainderRule || 'LARGEST_REMAINDER'
          );
          distributeByQuotas(groupCases, bucketPool, quotas);
        } else {
          distributeEqual(groupCases, bucketPool);
        }
      }
      break;
    }

    case 'CITY_WISE': {
      const groups = new Map<string, CandidateCase[]>();
      for (const c of eligibleCases) {
        const city = c.city || 'Unspecified';
        const arr = groups.get(city) ?? [];
        arr.push(c);
        groups.set(city, arr);
      }
      for (const [city, cityCases] of groups.entries()) {
        const explicitRuleIds = config.cityRules?.[city];
        let cityPool =
          explicitRuleIds && explicitRuleIds.length > 0
            ? executives.filter((e) => explicitRuleIds.includes(e.id))
            : executives.filter((e) => e.eligible_cities.length === 0 || e.eligible_cities.includes(city));

        if (cityPool.length === 0 && config.allowCityFallback) {
          cityPool = executives;
          warnings.push(`City "${city}" used fallback pool across all selected executives.`);
        }

        if (cityPool.length === 0) {
          for (const c of cityCases) {
            excludedCases.push({
              caseId: c.id,
              agreementId: c.agreement_id,
              reason: `No eligible executive configured for city "${city}"`,
              posPaise: c.principal_outstanding_paise,
            });
          }
        } else if (config.cityMode === 'WEIGHTED') {
          const weights = cityPool.map((ex) =>
            Math.max(0.01, Number(config.cityWeights?.[city]?.[ex.id] ?? config.weights?.[ex.id] ?? ex.default_weight ?? 1))
          );
          const quotas = computeQuotasWithRemainder(
            cityCases.length,
            weights,
            cityPool,
            config.remainderRule || 'LARGEST_REMAINDER'
          );
          distributeByQuotas(cityCases, cityPool, quotas);
        } else {
          distributeEqual(cityCases, cityPool);
        }
      }
      break;
    }

    case 'CAPACITY_BASED': {
      distributePosBalanced(eligibleCases, executives, !overrideCapacity);
      break;
    }

    case 'CUSTOM': {
      const mode = config.customMode || 'COUNT';
      if (mode === 'PERCENT') {
        const shares = executives.map((e) => Number(config.customCounts?.[e.id] ?? 0));
        const sum = shares.reduce((a, b) => a + b, 0);
        if (Math.abs(sum - 100) > 0.05) {
          throw new Error(`Custom percentages must total 100% (currently ${sum.toFixed(2)}%).`);
        }
        const quotas = computeQuotasWithRemainder(
          eligibleCases.length,
          shares,
          executives,
          config.remainderRule || 'LARGEST_REMAINDER'
        );
        distributeByQuotas(eligibleCases, executives, quotas);
      } else {
        const counts = executives.map((e) => Math.max(0, Math.round(Number(config.customCounts?.[e.id] ?? 0))));
        const totalRequested = counts.reduce((a, b) => a + b, 0);
        if (totalRequested !== eligibleCases.length) {
          throw new Error(
            `Custom case count total (${totalRequested}) must equal eligible selected cases (${eligibleCases.length}).`
          );
        }
        distributeByQuotas(eligibleCases, executives, counts);
      }
      break;
    }

    case 'HYBRID': {
      const stages = config.hybridStages || {};
      const groupByBucket = stages.groupByBucket !== false;
      const respectCity = stages.respectCityEligibility !== false;
      const respectCap = !overrideCapacity && stages.respectCapacity !== false;
      const allowFallback = stages.remainderFallback !== 'NONE';
      const inner = stages.innerMethod || 'POS_BALANCED';

      const buckets = new Map<string, CandidateCase[]>();
      for (const c of eligibleCases) {
        const key = groupByBucket ? c.bucket || 'Unspecified' : 'ALL';
        const arr = buckets.get(key) ?? [];
        arr.push(c);
        buckets.set(key, arr);
      }

      for (const [, bucketCases] of buckets.entries()) {
        // Sub-group by city if respecting city eligibility
        const cityMap = new Map<string, CandidateCase[]>();
        for (const c of bucketCases) {
          const ck = respectCity ? c.city || 'Unspecified' : 'ANY';
          const arr = cityMap.get(ck) ?? [];
          arr.push(c);
          cityMap.set(ck, arr);
        }

        for (const [city, list] of cityMap.entries()) {
          let pool = executives;
          if (respectCity && city !== 'ANY') {
            const matched = executives.filter(
              (e) => e.eligible_cities.length === 0 || e.eligible_cities.includes(city)
            );
            if (matched.length > 0) {
              pool = matched;
            } else if (!allowFallback) {
              for (const c of list) {
                excludedCases.push({
                  caseId: c.id,
                  agreementId: c.agreement_id,
                  reason: `No city-eligible executive for "${city}" (fallback disabled)`,
                  posPaise: c.principal_outstanding_paise,
                });
              }
              continue;
            } else {
              pool = executives;
            }
          }

          if (inner === 'POS_BALANCED') {
            distributePosBalanced(list, pool, respectCap);
          } else if (inner === 'WEIGHTED') {
            const weights = pool.map((e) => Math.max(0.01, e.default_weight));
            const quotas = computeQuotasWithRemainder(
              list.length,
              weights,
              pool,
              config.remainderRule || 'LARGEST_REMAINDER'
            );
            let cursor = 0;
            pool.forEach((ex, i) => {
              for (let k = 0; k < quotas[i] && cursor < list.length; k++) {
                const c = list[cursor];
                if (canTakeMore(ex.id, c.principal_outstanding_paise, respectCap)) {
                  assignCase(c, ex.id);
                } else if (allowFallback) {
                  const fallback = pool.find((f) => canTakeMore(f.id, c.principal_outstanding_paise, respectCap));
                  if (fallback) assignCase(c, fallback.id);
                  else {
                    excludedCases.push({
                      caseId: c.id,
                      agreementId: c.agreement_id,
                      reason: 'Hybrid capacity constraint reached',
                      posPaise: c.principal_outstanding_paise,
                    });
                  }
                } else {
                  excludedCases.push({
                    caseId: c.id,
                    agreementId: c.agreement_id,
                    reason: 'Hybrid executive capacity reached (fallback disabled)',
                    posPaise: c.principal_outstanding_paise,
                  });
                }
                cursor += 1;
              }
            });
          } else {
            // EQUAL or ROUND_ROBIN with capacity fallback
            let rIdx = 0;
            for (const c of list) {
              let chosen: CandidateExecutive | null = null;
              for (let a = 0; a < pool.length; a++) {
                const cand = pool[(rIdx + a) % pool.length];
                if (canTakeMore(cand.id, c.principal_outstanding_paise, respectCap)) {
                  chosen = cand;
                  rIdx = (rIdx + a + 1) % pool.length;
                  break;
                }
              }
              if (chosen) assignCase(c, chosen.id);
              else {
                excludedCases.push({
                  caseId: c.id,
                  agreementId: c.agreement_id,
                  reason: 'Hybrid capacity constraint reached',
                  posPaise: c.principal_outstanding_paise,
                });
              }
            }
          }
        }
      }
      break;
    }
  }

  // Build summaries
  const perExecutive: ExecutiveProjection[] = [];
  let capacityViolationsCount = 0;
  const projectedPosValues: number[] = [];

  for (const ex of executives) {
    const st = stateMap.get(ex.id)!;
    const projectedCases = ex.current_active_cases + st.addedCases;
    const projectedPosPaise = ex.current_active_pos_paise + st.addedPosPaise;
    const violation = projectedCases > ex.max_active_cases || projectedPosPaise > ex.max_active_pos_paise;
    if (violation) capacityViolationsCount += 1;
    if (st.addedCases > 0) projectedPosValues.push(projectedPosPaise);

    perExecutive.push({
      executiveId: ex.id,
      name: ex.name,
      currentCases: ex.current_active_cases,
      currentPosPaise: ex.current_active_pos_paise,
      addedCases: st.addedCases,
      addedPosPaise: st.addedPosPaise,
      projectedCases,
      projectedPosPaise,
      maxCases: ex.max_active_cases,
      maxPosPaise: ex.max_active_pos_paise,
      capacityViolation: violation,
    });
  }

  const bucketMap = new Map<string, { count: number; posPaise: number }>();
  const cityDistMap = new Map<string, { count: number; posPaise: number }>();
  const tierDistMap = new Map<string, { count: number; posPaise: number }>();

  let assignedPosPaise = 0;
  for (const a of assignments) {
    assignedPosPaise += a.posPaise;
    const b = a.bucket || 'Unspecified';
    const bCur = bucketMap.get(b) ?? { count: 0, posPaise: 0 };
    bCur.count += 1;
    bCur.posPaise += a.posPaise;
    bucketMap.set(b, bCur);

    const ci = a.city || 'Unspecified';
    const cCur = cityDistMap.get(ci) ?? { count: 0, posPaise: 0 };
    cCur.count += 1;
    cCur.posPaise += a.posPaise;
    cityDistMap.set(ci, cCur);

    if (a.metricTier) {
      const tCur = tierDistMap.get(a.metricTier) ?? { count: 0, posPaise: 0 };
      tCur.count += 1;
      tCur.posPaise += a.posPaise;
      tierDistMap.set(a.metricTier, tCur);
    }
  }

  const posImbalanceSpreadPaise =
    projectedPosValues.length > 1
      ? Math.max(...projectedPosValues) - Math.min(...projectedPosValues)
      : 0;

  return {
    method,
    resolvedSeed,
    totalSelectedCases: allSelectedCases.length,
    totalSelectedPosPaise: allSelectedCases.reduce((acc, c) => acc + c.principal_outstanding_paise, 0),
    eligibleCasesCount: eligibleCases.length,
    assignedCount: assignments.length,
    assignedPosPaise,
    unassignedCount: excludedCases.length,
    assignments,
    excludedCases,
    perExecutive,
    bucketDistribution: Array.from(bucketMap.entries()).map(([bucket, v]) => ({ bucket, ...v })),
    cityDistribution: Array.from(cityDistMap.entries()).map(([city, v]) => ({ city, ...v })),
    tierDistribution: Array.from(tierDistMap.entries()).map(([tier, v]) => ({ tier, ...v })),
    posImbalanceSpreadPaise,
    capacityViolationsCount,
    warnings,
  };
}
