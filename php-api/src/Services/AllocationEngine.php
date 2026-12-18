<?php

declare(strict_types=1);

namespace App\Services;

use App\Core\Money;
use InvalidArgumentException;

/**
 * Deterministic 12-Method Smart Case Allocation Engine (100% parity with Express engine).
 */
final class AllocationEngine
{
    public const METHODS = [
        'EQUAL',
        'ROUND_ROBIN',
        'ABC_RATIO',
        'LOWER_MIDDLE_UPPER',
        'POS_BALANCED',
        'WEIGHTED',
        'RANDOM_SHUFFLE',
        'BUCKET_WISE',
        'CITY_WISE',
        'CAPACITY_BASED',
        'CUSTOM',
        'HYBRID',
    ];

    public static function run(string $method, array $allSelectedCases, array $executives, array $config): array
    {
        if (!in_array($method, self::METHODS, true)) {
            throw new InvalidArgumentException("Unsupported allocation method: {$method}");
        }
        if (count($executives) === 0) {
            throw new InvalidArgumentException('At least one active executive must be selected.');
        }

        $allowReassign = !empty($config['allowReassign']);
        $overrideCapacity = !empty($config['overrideCapacity']);
        $warnings = [];
        $eligibleCases = [];
        $excludedCases = [];

        foreach ($allSelectedCases as $c) {
            $posPaise = (int) $c['principal_outstanding_paise'];
            if ($c['case_status'] === 'Closed Settled' || $c['settlement_status'] === 'FULLY_SETTLED') {
                $excludedCases[] = ['caseId' => $c['id'], 'agreementId' => $c['agreement_id'], 'reason' => 'Case is already closed & settled (FULLY_SETTLED)', 'posPaise' => $posPaise];
                continue;
            }
            if ($c['case_status'] === 'Rollback Assigned' || $c['case_status'] === 'Rollback Closed' || !empty($c['is_locked'])) {
                $excludedCases[] = ['caseId' => $c['id'], 'agreementId' => $c['agreement_id'], 'reason' => 'Case is locked or under Rollback workflow', 'posPaise' => $posPaise];
                continue;
            }
            if ($c['case_status'] === 'Release Requested') {
                $excludedCases[] = ['caseId' => $c['id'], 'agreementId' => $c['agreement_id'], 'reason' => 'Pending release approval', 'posPaise' => $posPaise];
                continue;
            }
            if ($c['case_status'] === 'Restricted / Under Review') {
                $excludedCases[] = ['caseId' => $c['id'], 'agreementId' => $c['agreement_id'], 'reason' => 'Restricted / Under Review', 'posPaise' => $posPaise];
                continue;
            }
            if (!$allowReassign && $c['current_owner_id'] !== null) {
                $ownerName = $c['current_owner_name'] ?: 'executive';
                $excludedCases[] = ['caseId' => $c['id'], 'agreementId' => $c['agreement_id'], 'reason' => "Already assigned to {$ownerName} (enable Reassign to include)", 'posPaise' => $posPaise];
                continue;
            }
            $eligibleCases[] = $c;
        }

        $stateMap = [];
        foreach ($executives as $ex) {
            $stateMap[(int) $ex['id']] = [
                'exec' => $ex,
                'addedCases' => 0,
                'addedPosPaise' => 0,
            ];
        }

        $canTakeMore = static function (int $execId, int $posPaise, bool $enforceCap) use (&$stateMap, $overrideCapacity): bool {
            if (!$enforceCap || $overrideCapacity) {
                return true;
            }
            if (!isset($stateMap[$execId])) {
                return false;
            }
            $st = $stateMap[$execId];
            $nextCases = (int) $st['exec']['current_active_cases'] + $st['addedCases'] + 1;
            $nextPos = (int) $st['exec']['current_active_pos_paise'] + $st['addedPosPaise'] + $posPaise;
            return $nextCases <= (int) $st['exec']['max_active_cases'] && $nextPos <= (int) $st['exec']['max_active_pos_paise'];
        };

        $assignments = [];
        $assignCase = static function (array $c, int $execId, ?string $tier = null) use (&$stateMap, &$assignments): void {
            $stateMap[$execId]['addedCases'] += 1;
            $stateMap[$execId]['addedPosPaise'] += (int) $c['principal_outstanding_paise'];
            $ex = $stateMap[$execId]['exec'];
            $assignments[] = [
                'caseId' => (int) $c['id'],
                'agreementId' => (string) $c['agreement_id'],
                'customerName' => (string) $c['customer_name'],
                'city' => $c['city'],
                'bucket' => $c['bucket'],
                'posPaise' => (int) $c['principal_outstanding_paise'],
                'previousOwnerId' => $c['current_owner_id'] !== null ? (int) $c['current_owner_id'] : null,
                'previousOwnerName' => $c['current_owner_name'],
                'newOwnerId' => (int) $ex['id'],
                'newOwnerName' => (string) $ex['name'],
                'metricTier' => $tier,
                'version' => (int) $c['version'],
            ];
        };

        $distributeEqual = static function (array $casesList, array $pool, ?string $tier = null, ?bool $enforceCapOpt = null) use (&$excludedCases, $canTakeMore, $assignCase, $overrideCapacity): void {
            $enforceCap = $enforceCapOpt ?? !$overrideCapacity;
            $pool = array_values($pool);
            $poolCount = count($pool);
            if ($poolCount === 0 || count($casesList) === 0) {
                return;
            }
            $idx = 0;
            foreach ($casesList as $c) {
                $chosen = null;
                for ($attempt = 0; $attempt < $poolCount; $attempt++) {
                    $cand = $pool[($idx + $attempt) % $poolCount];
                    if ($canTakeMore((int) $cand['id'], (int) $c['principal_outstanding_paise'], $enforceCap)) {
                        $chosen = $cand;
                        $idx = ($idx + $attempt + 1) % $poolCount;
                        break;
                    }
                }
                if ($chosen === null) {
                    $excludedCases[] = [
                        'caseId' => $c['id'],
                        'agreementId' => $c['agreement_id'],
                        'reason' => 'All selected executives reached capacity limit',
                        'posPaise' => (int) $c['principal_outstanding_paise'],
                    ];
                } else {
                    $assignCase($c, (int) $chosen['id'], $tier);
                }
            }
        };

        $distributeByQuotas = static function (array $casesList, array $pool, array $quotas, ?string $tier = null, ?bool $enforceCapOpt = null) use (&$excludedCases, &$warnings, $canTakeMore, $assignCase, $overrideCapacity): void {
            $enforceCap = $enforceCapOpt ?? !$overrideCapacity;
            $pool = array_values($pool);
            $casesList = array_values($casesList);
            $cursor = 0;
            $overflow = [];
            foreach ($pool as $i => $ex) {
                $q = (int) ($quotas[$i] ?? 0);
                for ($k = 0; $k < $q && $cursor < count($casesList); $k++) {
                    $c = $casesList[$cursor];
                    if ($canTakeMore((int) $ex['id'], (int) $c['principal_outstanding_paise'], $enforceCap)) {
                        $assignCase($c, (int) $ex['id'], $tier);
                    } else {
                        $overflow[] = $c;
                    }
                    $cursor++;
                }
            }
            if (count($overflow) > 0) {
                $warnings[] = count($overflow) . ' case(s) exceeded primary executive capacity quota and were re-evaluated across remaining pool capacity.';
                foreach ($overflow as $c) {
                    $fallback = null;
                    foreach ($pool as $cand) {
                        if ($canTakeMore((int) $cand['id'], (int) $c['principal_outstanding_paise'], $enforceCap)) {
                            $fallback = $cand;
                            break;
                        }
                    }
                    if ($fallback !== null) {
                        $assignCase($c, (int) $fallback['id'], $tier);
                    } else {
                        $excludedCases[] = [
                            'caseId' => $c['id'],
                            'agreementId' => $c['agreement_id'],
                            'reason' => 'All selected executives reached capacity limit',
                            'posPaise' => (int) $c['principal_outstanding_paise'],
                        ];
                    }
                }
            }
        };

        $distributePosBalanced = static function (array $casesList, array $pool, bool $enforceCap, ?string $tier = null) use (&$stateMap, &$excludedCases, $canTakeMore, $assignCase, $config): void {
            $sorted = $casesList;
            usort($sorted, static fn($a, $b) => ((int) $b['principal_outstanding_paise'] <=> (int) $a['principal_outstanding_paise']) ?: ((int) $a['id'] <=> (int) $b['id']));
            $totalWorkloadMode = ($config['balanceMode'] ?? 'TOTAL_WORKLOAD') !== 'BATCH_ONLY';

            foreach ($sorted as $c) {
                $candidates = array_values(array_filter(
                    $pool,
                    static fn($ex) => $canTakeMore((int) $ex['id'], (int) $c['principal_outstanding_paise'], $enforceCap)
                ));
                if (count($candidates) === 0) {
                    $excludedCases[] = [
                        'caseId' => $c['id'],
                        'agreementId' => $c['agreement_id'],
                        'reason' => 'All selected executives reached capacity limit',
                        'posPaise' => (int) $c['principal_outstanding_paise'],
                    ];
                    continue;
                }
                usort($candidates, static function ($a, $b) use (&$stateMap, $totalWorkloadMode): int {
                    $sa = $stateMap[(int) $a['id']];
                    $sb = $stateMap[(int) $b['id']];
                    $posA = ($totalWorkloadMode ? (int) $a['current_active_pos_paise'] : 0) + $sa['addedPosPaise'];
                    $posB = ($totalWorkloadMode ? (int) $b['current_active_pos_paise'] : 0) + $sb['addedPosPaise'];
                    return ($posA <=> $posB) ?: ($sa['addedCases'] <=> $sb['addedCases']) ?: ((int) $a['id'] <=> (int) $b['id']);
                });
                $assignCase($c, (int) $candidates[0]['id'], $tier);
            }
        };

        $resolvedSeed = null;

        switch ($method) {
            case 'EQUAL': {
                $rule = (string) ($config['remainderRule'] ?? 'ROUND_ROBIN');
                if ($rule === 'ROUND_ROBIN') {
                    $distributeEqual($eligibleCases, $executives);
                } else {
                    $quotas = self::computeQuotasWithRemainder(count($eligibleCases), array_fill(0, count($executives), 1.0), $executives, $rule);
                    $distributeByQuotas($eligibleCases, $executives, $quotas);
                }
                break;
            }
            case 'ROUND_ROBIN': {
                $startIdx = 0;
                if (!empty($config['startExecutiveId'])) {
                    $targetId = (int) $config['startExecutiveId'];
                    foreach ($executives as $idx => $e) {
                        if ((int) $e['id'] === $targetId) {
                            $startIdx = $idx;
                            break;
                        }
                    }
                }
                $rotated = array_merge(array_slice($executives, $startIdx), array_slice($executives, 0, $startIdx));
                $distributeEqual($eligibleCases, $rotated);
                break;
            }
            case 'ABC_RATIO': {
                $ratios = $config['ratios'] ?? [];
                $shares = array_map(static fn($e) => (float) ($ratios[(string) $e['id']] ?? $ratios[(int) $e['id']] ?? 0), $executives);
                $sum = array_sum($shares);
                if (abs($sum - 100.0) > 0.05) {
                    throw new InvalidArgumentException(sprintf('ABC ratios must total 100%% (currently %.2f%%).', $sum));
                }
                $quotas = self::computeQuotasWithRemainder(count($eligibleCases), $shares, $executives, (string) ($config['remainderRule'] ?? 'LARGEST_REMAINDER'));
                $distributeByQuotas($eligibleCases, $executives, $quotas);
                break;
            }
            case 'LOWER_MIDDLE_UPPER': {
                $metric = (string) ($config['lmuMetric'] ?? 'POS');
                $mode = (string) ($config['lmuMode'] ?? 'QUANTILE');
                $sorted = $eligibleCases;
                usort($sorted, static fn($a, $b) => (self::getMetricValue($a, $metric) <=> self::getMetricValue($b, $metric)) ?: ((int) $a['id'] <=> (int) $b['id']));

                $lower = [];
                $middle = [];
                $upper = [];

                if ($mode === 'VALUE_RANGE') {
                    $lowerMax = $metric === 'CASE_AGE'
                        ? (int) round((float) ($config['lmuLowerMax'] ?? 50000))
                        : Money::requirePaise((string) ($config['lmuLowerMax'] ?? '50000'), 'lmuLowerMax', true);
                    $middleMax = $metric === 'CASE_AGE'
                        ? (int) round((float) ($config['lmuMiddleMax'] ?? 150000))
                        : Money::requirePaise((string) ($config['lmuMiddleMax'] ?? '150000'), 'lmuMiddleMax', true);
                    if ($middleMax < $lowerMax) {
                        throw new InvalidArgumentException('Middle tier upper threshold must be greater than or equal to Lower tier threshold.');
                    }
                    foreach ($sorted as $c) {
                        $v = self::getMetricValue($c, $metric);
                        if ($v <= $lowerMax) {
                            $lower[] = $c;
                        } elseif ($v <= $middleMax) {
                            $middle[] = $c;
                        } else {
                            $upper[] = $c;
                        }
                    }
                } else {
                    $n = count($sorted);
                    $cut1 = (int) ceil($n / 3);
                    $cut2 = (int) ceil((2 * $n) / 3);
                    foreach ($sorted as $idx => $c) {
                        if ($idx < $cut1) {
                            $lower[] = $c;
                        } elseif ($idx < $cut2) {
                            $middle[] = $c;
                        } else {
                            $upper[] = $c;
                        }
                    }
                }

                foreach (['LOWER' => $lower, 'MIDDLE' => $middle, 'UPPER' => $upper] as $tier => $list) {
                    $customIds = $config['tierExecutives'][$tier] ?? [];
                    $pool = !empty($customIds)
                        ? array_values(array_filter($executives, static fn($e) => in_array((int) $e['id'], array_map('intval', $customIds), true)))
                        : $executives;
                    if (count($pool) === 0 && count($list) > 0) {
                        foreach ($list as $c) {
                            $excludedCases[] = ['caseId' => $c['id'], 'agreementId' => $c['agreement_id'], 'reason' => "No executive assigned for {$tier} metric tier", 'posPaise' => (int) $c['principal_outstanding_paise']];
                        }
                    } else {
                        $distributeEqual($list, $pool, $tier);
                    }
                }
                break;
            }
            case 'POS_BALANCED':
            case 'CAPACITY_BASED': {
                $distributePosBalanced($eligibleCases, $executives, !$overrideCapacity);
                break;
            }
            case 'WEIGHTED': {
                $weightsCfg = $config['weights'] ?? [];
                $weights = array_map(
                    static fn($e) => max(0.01, (float) ($weightsCfg[(string) $e['id']] ?? $weightsCfg[(int) $e['id']] ?? $e['default_weight'] ?? 1.0)),
                    $executives
                );
                $quotas = self::computeQuotasWithRemainder(count($eligibleCases), $weights, $executives, (string) ($config['remainderRule'] ?? 'LARGEST_REMAINDER'));
                $distributeByQuotas($eligibleCases, $executives, $quotas);
                break;
            }
            case 'RANDOM_SHUFFLE': {
                $resolvedSeed = !empty($config['seed']) && trim((string) $config['seed']) !== ''
                    ? trim((string) $config['seed'])
                    : bin2hex(random_bytes(6));
                $shuffled = self::deterministicShuffle($eligibleCases, $resolvedSeed);
                $enforceCap = !$overrideCapacity || !empty($config['respectCapacityInShuffle']);
                $distributeEqual($shuffled, $executives, null, $enforceCap);
                break;
            }
            case 'BUCKET_WISE': {
                $groups = [];
                foreach ($eligibleCases as $c) {
                    $b = ($c['bucket'] !== null && $c['bucket'] !== '') ? (string) $c['bucket'] : 'Unspecified';
                    $groups[$b][] = $c;
                }
                foreach ($groups as $bucket => $groupCases) {
                    $explicitIds = $config['bucketRules'][$bucket] ?? [];
                    if (!empty($explicitIds)) {
                        $pool = array_values(array_filter($executives, static fn($e) => in_array((int) $e['id'], array_map('intval', $explicitIds), true)));
                    } else {
                        $pool = array_values(array_filter($executives, static fn($ex) => empty($ex['eligible_buckets']) || in_array($bucket, $ex['eligible_buckets'], true)));
                    }
                    if (count($pool) === 0 && ($config['allowBucketFallback'] ?? true) !== false) {
                        $pool = $executives;
                        $warnings[] = "No executive had explicit eligibility for bucket \"{$bucket}\"; distributed across all selected executives.";
                    }
                    if (count($pool) === 0) {
                        foreach ($groupCases as $c) {
                            $excludedCases[] = ['caseId' => $c['id'], 'agreementId' => $c['agreement_id'], 'reason' => "No eligible executive configured for bucket \"{$bucket}\"", 'posPaise' => (int) $c['principal_outstanding_paise']];
                        }
                    } elseif (($config['bucketMode'] ?? 'EQUAL') === 'WEIGHTED') {
                        $weights = array_map(static function ($ex) use ($config, $bucket): float {
                            $w = $config['bucketWeights'][$bucket][(string) $ex['id']]
                                ?? $config['bucketWeights'][$bucket][(int) $ex['id']]
                                ?? $config['weights'][(string) $ex['id']]
                                ?? $ex['default_weight']
                                ?? 1.0;
                            return max(0.01, (float) $w);
                        }, $pool);
                        $quotas = self::computeQuotasWithRemainder(count($groupCases), $weights, $pool, (string) ($config['remainderRule'] ?? 'LARGEST_REMAINDER'));
                        $distributeByQuotas($groupCases, $pool, $quotas);
                    } else {
                        $distributeEqual($groupCases, $pool);
                    }
                }
                break;
            }
            case 'CITY_WISE': {
                $groups = [];
                foreach ($eligibleCases as $c) {
                    $city = ($c['city'] !== null && $c['city'] !== '') ? (string) $c['city'] : 'Unspecified';
                    $groups[$city][] = $c;
                }
                foreach ($groups as $city => $cityCases) {
                    $explicitIds = $config['cityRules'][$city] ?? [];
                    if (!empty($explicitIds)) {
                        $pool = array_values(array_filter($executives, static fn($e) => in_array((int) $e['id'], array_map('intval', $explicitIds), true)));
                    } else {
                        $pool = array_values(array_filter($executives, static fn($ex) => empty($ex['eligible_cities']) || in_array($city, $ex['eligible_cities'], true)));
                    }
                    if (count($pool) === 0 && !empty($config['allowCityFallback'])) {
                        $pool = $executives;
                        $warnings[] = "City \"{$city}\" used fallback pool across all selected executives.";
                    }
                    if (count($pool) === 0) {
                        foreach ($cityCases as $c) {
                            $excludedCases[] = ['caseId' => $c['id'], 'agreementId' => $c['agreement_id'], 'reason' => "No eligible executive configured for city \"{$city}\"", 'posPaise' => (int) $c['principal_outstanding_paise']];
                        }
                    } elseif (($config['cityMode'] ?? 'EQUAL') === 'WEIGHTED') {
                        $weights = array_map(static function ($ex) use ($config, $city): float {
                            $w = $config['cityWeights'][$city][(string) $ex['id']]
                                ?? $config['cityWeights'][$city][(int) $ex['id']]
                                ?? $config['weights'][(string) $ex['id']]
                                ?? $ex['default_weight']
                                ?? 1.0;
                            return max(0.01, (float) $w);
                        }, $pool);
                        $quotas = self::computeQuotasWithRemainder(count($cityCases), $weights, $pool, (string) ($config['remainderRule'] ?? 'LARGEST_REMAINDER'));
                        $distributeByQuotas($cityCases, $pool, $quotas);
                    } else {
                        $distributeEqual($cityCases, $pool);
                    }
                }
                break;
            }
            case 'CUSTOM': {
                $mode = (string) ($config['customMode'] ?? 'COUNT');
                $customCounts = $config['customCounts'] ?? [];
                if ($mode === 'PERCENT') {
                    $shares = array_map(static fn($e) => (float) ($customCounts[(string) $e['id']] ?? $customCounts[(int) $e['id']] ?? 0), $executives);
                    $sum = array_sum($shares);
                    if (abs($sum - 100.0) > 0.05) {
                        throw new InvalidArgumentException(sprintf('Custom percentages must total 100%% (currently %.2f%%).', $sum));
                    }
                    $quotas = self::computeQuotasWithRemainder(count($eligibleCases), $shares, $executives, (string) ($config['remainderRule'] ?? 'LARGEST_REMAINDER'));
                    $distributeByQuotas($eligibleCases, $executives, $quotas);
                } else {
                    $counts = array_map(static fn($e) => max(0, (int) round((float) ($customCounts[(string) $e['id']] ?? $customCounts[(int) $e['id']] ?? 0))), $executives);
                    $totalRequested = array_sum($counts);
                    if ($totalRequested !== count($eligibleCases)) {
                        throw new InvalidArgumentException("Custom case count total ({$totalRequested}) must equal eligible selected cases (" . count($eligibleCases) . ').');
                    }
                    $distributeByQuotas($eligibleCases, $executives, $counts);
                }
                break;
            }
            case 'HYBRID': {
                $stages = $config['hybridStages'] ?? [];
                $groupByBucket = ($stages['groupByBucket'] ?? true) !== false;
                $respectCity = ($stages['respectCityEligibility'] ?? true) !== false;
                $respectCap = !$overrideCapacity && (($stages['respectCapacity'] ?? true) !== false);
                $allowFallback = ($stages['remainderFallback'] ?? 'ROUND_ROBIN') !== 'NONE';
                $inner = (string) ($stages['innerMethod'] ?? 'POS_BALANCED');

                $buckets = [];
                foreach ($eligibleCases as $c) {
                    $k = $groupByBucket ? (($c['bucket'] ?: 'Unspecified')) : 'ALL';
                    $buckets[$k][] = $c;
                }
                foreach ($buckets as $bucketCases) {
                    $cityMap = [];
                    foreach ($bucketCases as $c) {
                        $ck = $respectCity ? ($c['city'] ?: 'Unspecified') : 'ANY';
                        $cityMap[$ck][] = $c;
                    }
                    foreach ($cityMap as $city => $list) {
                        $pool = $executives;
                        if ($respectCity && $city !== 'ANY') {
                            $matched = array_values(array_filter($executives, static fn($e) => empty($e['eligible_cities']) || in_array($city, $e['eligible_cities'], true)));
                            if (count($matched) > 0) {
                                $pool = $matched;
                            } elseif (!$allowFallback) {
                                foreach ($list as $c) {
                                    $excludedCases[] = ['caseId' => $c['id'], 'agreementId' => $c['agreement_id'], 'reason' => "No city-eligible executive for \"{$city}\" (fallback disabled)", 'posPaise' => (int) $c['principal_outstanding_paise']];
                                }
                                continue;
                            }
                        }

                        if ($inner === 'POS_BALANCED') {
                            $distributePosBalanced($list, $pool, $respectCap);
                        } elseif ($inner === 'WEIGHTED') {
                            $weights = array_map(static fn($e) => max(0.01, (float) $e['default_weight']), $pool);
                            $quotas = self::computeQuotasWithRemainder(count($list), $weights, $pool, (string) ($config['remainderRule'] ?? 'LARGEST_REMAINDER'));
                            $distributeByQuotas($list, $pool, $quotas, null, $respectCap);
                        } else {
                            $distributeEqual($list, $pool, null, $respectCap);
                        }
                    }
                }
                break;
            }
        }

        $perExecutive = [];
        $capacityViolationsCount = 0;
        $projectedPosValues = [];

        foreach ($executives as $ex) {
            $st = $stateMap[(int) $ex['id']];
            $projectedCases = (int) $ex['current_active_cases'] + $st['addedCases'];
            $projectedPosPaise = (int) $ex['current_active_pos_paise'] + $st['addedPosPaise'];
            $violation = $projectedCases > (int) $ex['max_active_cases'] || $projectedPosPaise > (int) $ex['max_active_pos_paise'];
            if ($violation) {
                $capacityViolationsCount++;
            }
            if ($st['addedCases'] > 0) {
                $projectedPosValues[] = $projectedPosPaise;
            }
            $perExecutive[] = [
                'executiveId' => (int) $ex['id'],
                'name' => (string) $ex['name'],
                'currentCases' => (int) $ex['current_active_cases'],
                'currentPosPaise' => (int) $ex['current_active_pos_paise'],
                'addedCases' => $st['addedCases'],
                'addedPosPaise' => $st['addedPosPaise'],
                'projectedCases' => $projectedCases,
                'projectedPosPaise' => $projectedPosPaise,
                'maxCases' => (int) $ex['max_active_cases'],
                'maxPosPaise' => (int) $ex['max_active_pos_paise'],
                'capacityViolation' => $violation,
            ];
        }

        $bucketMap = [];
        $cityDistMap = [];
        $tierDistMap = [];
        $assignedPosPaise = 0;

        foreach ($assignments as $a) {
            $assignedPosPaise += $a['posPaise'];
            $b = $a['bucket'] ?: 'Unspecified';
            $bucketMap[$b] ??= ['bucket' => $b, 'count' => 0, 'posPaise' => 0];
            $bucketMap[$b]['count'] += 1;
            $bucketMap[$b]['posPaise'] += $a['posPaise'];

            $ci = $a['city'] ?: 'Unspecified';
            $cityDistMap[$ci] ??= ['city' => $ci, 'count' => 0, 'posPaise' => 0];
            $cityDistMap[$ci]['count'] += 1;
            $cityDistMap[$ci]['posPaise'] += $a['posPaise'];

            if ($a['metricTier'] !== null) {
                $t = $a['metricTier'];
                $tierDistMap[$t] ??= ['tier' => $t, 'count' => 0, 'posPaise' => 0];
                $tierDistMap[$t]['count'] += 1;
                $tierDistMap[$t]['posPaise'] += $a['posPaise'];
            }
        }

        $posSpread = count($projectedPosValues) > 1 ? max($projectedPosValues) - min($projectedPosValues) : 0;

        return [
            'method' => $method,
            'resolvedSeed' => $resolvedSeed,
            'totalSelectedCases' => count($allSelectedCases),
            'totalSelectedPosPaise' => array_sum(array_map(static fn($c) => (int) $c['principal_outstanding_paise'], $allSelectedCases)),
            'eligibleCasesCount' => count($eligibleCases),
            'assignedCount' => count($assignments),
            'assignedPosPaise' => $assignedPosPaise,
            'unassignedCount' => count($excludedCases),
            'assignments' => $assignments,
            'excludedCases' => $excludedCases,
            'perExecutive' => $perExecutive,
            'bucketDistribution' => array_values($bucketMap),
            'cityDistribution' => array_values($cityDistMap),
            'tierDistribution' => array_values($tierDistMap),
            'posImbalanceSpreadPaise' => $posSpread,
            'capacityViolationsCount' => $capacityViolationsCount,
            'warnings' => $warnings,
        ];
    }

    private static function getMetricValue(array $c, string $metric): int
    {
        return match ($metric) {
            'EMI' => (int) $c['emi_amount_paise'],
            'FORECLOSURE' => (int) $c['approximate_foreclosure_amount_paise'],
            'CASE_AGE' => (int) $c['case_age_days'],
            default => (int) $c['principal_outstanding_paise'],
        };
    }

    public static function computeQuotasWithRemainder(int $total, array $shares, array $executives, string $rule = 'LARGEST_REMAINDER'): array
    {
        $sum = array_sum($shares);
        if ($sum <= 0 || $total <= 0) {
            return array_fill(0, count($shares), 0);
        }
        $exact = array_map(static fn($s) => ($s / $sum) * $total, $shares);
        $floors = array_map(static fn($e) => (int) floor($e), $exact);
        $remainder = $total - array_sum($floors);
        if ($remainder <= 0) {
            return $floors;
        }
        if ($rule === 'FIRST_EXEC') {
            $floors[0] += $remainder;
            return $floors;
        }
        if ($rule === 'ROUND_ROBIN') {
            $n = count($executives);
            for ($i = 0; $i < $n && $remainder > 0; $i++) {
                $floors[$i % $n] += 1;
                $remainder--;
            }
            return $floors;
        }
        if ($rule === 'HIGHEST_WEIGHT') {
            $order = [];
            foreach ($executives as $idx => $ex) {
                $order[] = ['idx' => $idx, 'weight' => (float) ($ex['default_weight'] ?? 1.0), 'share' => $shares[$idx]];
            }
            usort($order, static fn($a, $b) => ($b['weight'] <=> $a['weight']) ?: ($b['share'] <=> $a['share']) ?: ($a['idx'] <=> $b['idx']));
            foreach ($order as $o) {
                if ($remainder <= 0) {
                    break;
                }
                $floors[$o['idx']] += 1;
                $remainder--;
            }
            return $floors;
        }
        $order = [];
        foreach ($exact as $idx => $e) {
            $order[] = ['idx' => $idx, 'frac' => $e - $floors[$idx]];
        }
        usort($order, static fn($a, $b) => ($b['frac'] <=> $a['frac']) ?: ($a['idx'] <=> $b['idx']));
        foreach ($order as $o) {
            if ($remainder <= 0) {
                break;
            }
            $floors[$o['idx']] += 1;
            $remainder--;
        }
        return $floors;
    }

    /**
     * Deterministic Fisher-Yates seeded sort using SHA-256 item score (stable across platforms & 64-bit PHP).
     */
    private static function deterministicShuffle(array $items, string $seed): array
    {
        $indexed = [];
        foreach ($items as $item) {
            $score = hash('sha256', $seed . '|' . $item['id'] . '|' . $item['agreement_id']);
            $indexed[] = ['score' => $score, 'item' => $item];
        }
        usort($indexed, static fn($a, $b) => strcmp($a['score'], $b['score']) ?: ((int) $a['item']['id'] <=> (int) $b['item']['id']));
        return array_map(static fn($x) => $x['item'], $indexed);
    }
}
