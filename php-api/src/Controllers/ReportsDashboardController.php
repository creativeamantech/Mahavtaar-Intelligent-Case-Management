<?php

declare(strict_types=1);

namespace App\Controllers;

use App\Core\Audit;
use App\Core\Database;
use App\Core\Money;
use App\Core\Response;
use App\Core\Security;
use App\Core\Time;
use PDO;

final class ReportsDashboardController
{
    private const FULLY_SETTLED_EXPR = "(c.settlement_status = 'FULLY_SETTLED' OR c.case_status = 'Closed Settled')";
    private const PARTIALLY_PAID_EXPR = "(c.settlement_status = 'PARTIALLY_PAID')";
    private const PENDING_SETTLEMENT_EXPR = "(c.settlement_status = 'PENDING_SETTLEMENT_REVIEW')";
    private const UNPAID_CASE_EXPR = "(c.settlement_status = 'UNPAID')";
    private const PENDING_REVIEW_CASE_EXPR = "((NOT (c.settlement_status = 'FULLY_SETTLED' OR c.case_status = 'Closed Settled')) AND ((c.settlement_status = 'PENDING_SETTLEMENT_REVIEW') OR EXISTS (SELECT 1 FROM payment_transactions pt WHERE pt.case_id = c.id AND pt.decision = 'PENDING_REVIEW')))";

    private const REPORT_CATALOG = [
        ['key' => 'city_allocation', 'title' => '1. City-Wise Case Allocation', 'category' => 'Allocation', 'description' => 'Unique case count and POS grouped by city and assignment state.'],
        ['key' => 'bucket_allocation', 'title' => '2. Bucket-Wise Case Allocation', 'category' => 'Allocation', 'description' => 'Unique case count and POS grouped by delinquency bucket.'],
        ['key' => 'executive_allocation', 'title' => '3. Executive-Wise Case Allocation', 'category' => 'Allocation', 'description' => 'Active assigned case count, POS, and capacity utilization per executive.'],
        ['key' => 'city_dac', 'title' => '4. City-Wise DAC Collection', 'category' => 'Collection', 'description' => 'Confirmed Paid DAC collection by city (ECS & Special strictly excluded).'],
        ['key' => 'bucket_dac', 'title' => '5. Bucket-Wise DAC Collection', 'category' => 'Collection', 'description' => 'Confirmed Paid DAC collection by delinquency bucket.'],
        ['key' => 'executive_dac', 'title' => '6. Executive-Wise DAC Collection', 'category' => 'Collection', 'description' => 'Historical ownership-attributed Paid DAC credit per executive (ECS/Special separated).'],
        ['key' => 'employee_city_collection', 'title' => '7. Employee-Wise City Collection', 'category' => 'Collection', 'description' => 'Paid DAC, ECS, and Special breakdown per executive and city.'],
        ['key' => 'employee_bucket_collection', 'title' => '8. Employee-Wise Bucket Collection', 'category' => 'Collection', 'description' => 'Paid DAC, ECS, and Special breakdown per executive and bucket.'],
        ['key' => 'city_bucket_collection', 'title' => '9. City + Bucket Collection', 'category' => 'Collection', 'description' => 'Combined City x Bucket unique case POS with separate DAC, ECS, and Special totals.'],
        ['key' => 'ecs_city_bucket', 'title' => '10. ECS by City and Bucket', 'category' => 'Collection', 'description' => 'Confirmed Paid ECS mandate collections grouped by city and bucket.'],
        ['key' => 'special_city_bucket', 'title' => '11. Special by City and Bucket', 'category' => 'Collection', 'description' => 'Confirmed Paid Special/Settlement collections grouped by city and bucket.'],
        ['key' => 'unpaid_city_bucket', 'title' => '12. Unsettled & Unpaid Cases by City and Bucket', 'category' => 'Lifecycle', 'description' => 'Unique unsettled cases (UNPAID, PARTIALLY_PAID, PENDING_SETTLEMENT_REVIEW) and POS exposure grouped by city and bucket.'],
        ['key' => 'paid_city_bucket', 'title' => '13. Fully Settled Cases by City and Bucket', 'category' => 'Lifecycle', 'description' => 'Unique Management-confirmed FULLY_SETTLED case count and POS grouped by city and bucket (partial payments excluded).'],
        ['key' => 'rollback_city_bucket', 'title' => '14. Rollback by City and Bucket', 'category' => 'Lifecycle', 'description' => 'Post-settlement rollback exception cases and POS by city and bucket.'],
        ['key' => 'released_by_executive', 'title' => '15. Released Cases by Executive', 'category' => 'Lifecycle', 'description' => 'Approved case releases grouped by previous executive and release reason.'],
        ['key' => 'ready_to_assign_ageing', 'title' => '16. Ready-to-Assign Ageing', 'category' => 'Lifecycle', 'description' => 'Eligible pool cases waiting for shuffle ordered by release ageing.'],
        ['key' => 'ownership_duration', 'title' => '17. Ownership Duration', 'category' => 'Lifecycle', 'description' => 'Historical and open ownership intervals with exact duration in days.'],
        ['key' => 'transfer_history', 'title' => '18. Transfer History', 'category' => 'Lifecycle', 'description' => 'Audit register of employee transfer requests, acceptances, and approvals.'],
        ['key' => 'payment_attribution_history', 'title' => '19. Payment Attribution History', 'category' => 'Collection', 'description' => 'Transaction-level payment log showing timestamp-based ownership resolution.'],
        ['key' => 'allocation_performance', 'title' => '20. Allocation Performance', 'category' => 'Performance', 'description' => 'Smart Distribution batch execution history with algorithm and POS summary.'],
        ['key' => 'executive_workload_comparison', 'title' => '21. Executive Workload Comparison', 'category' => 'Performance', 'description' => 'Side-by-side active cases, active POS, capacity headroom, and DAC yield.'],
        ['key' => 'allocation_gap_analysis', 'title' => '22. Allocation Gap Analysis', 'category' => 'Performance', 'description' => 'City x Bucket matrix highlighting unassigned and Ready-to-Assign POS gaps.'],
    ];

    private static function resolveClientScope(PDO $pdo, array $user): array
    {
        $authIds = Security::getAuthorizedClientIds($pdo, $user);
        $clientId = !empty($_GET['clientId']) ? (int) $_GET['clientId'] : null;
        if ($clientId !== null) {
            if (!Security::userCanAccessClient($pdo, $user, $clientId)) {
                return ['error' => 'Forbidden: unauthorized client scope.', 'scopeClients' => []];
            }
            return ['error' => null, 'scopeClients' => [$clientId]];
        }
        return ['error' => null, 'scopeClients' => $authIds];
    }

    public static function managementDashboard(PDO $pdo, array $user): never
    {
        Security::requireManagement($user);
        $scopeRes = self::resolveClientScope($pdo, $user);
        if ($scopeRes['error'] !== null) {
            Response::error($scopeRes['error'], 403);
        }
        $scopeClients = $scopeRes['scopeClients'];
        if (count($scopeClients) === 0) {
            Response::json([
                'kpis' => [
                    'totalCases' => 0, 'totalPosPaise' => 0, 'assignedCases' => 0, 'assignedPosPaise' => 0,
                    'unassignedCases' => 0, 'unassignedPosPaise' => 0, 'paidCases' => 0, 'paidPosPaise' => 0,
                    'fullySettledCases' => 0, 'fullySettledPosPaise' => 0, 'partiallyPaidCases' => 0,
                    'partiallyPaidPosPaise' => 0, 'unpaidCases' => 0, 'unpaidPosPaise' => 0,
                    'pendingSettlementReviewCases' => 0, 'pendingSettlementReviewPosPaise' => 0,
                    'discrepancyCasesCount' => 0, 'readyToAssignCases' => 0, 'readyToAssignPosPaise' => 0,
                    'releaseRequestsCount' => 0, 'rollbackCases' => 0, 'rollbackPosPaise' => 0,
                    'restrictedCases' => 0, 'restrictedPosPaise' => 0, 'totalDacPaise' => 0,
                    'totalEcsPaise' => 0, 'totalSpecialPaise' => 0, 'pendingPaymentDecisionsCount' => 0,
                    'unattributedPaymentsCount' => 0, 'activeClients' => 0, 'activeExecutives' => 0,
                ],
                'facets' => ['buckets' => [], 'cities' => [], 'executives' => []],
                'hierarchyLevel' => 'ALLOCATION_STATE',
                'breakdownRows' => [],
                'recentBatches' => [],
            ]);
        }

        $orgId = (int) $user['organization_id'];
        $ph = Database::placeholders($scopeClients);
        $where = ['c.organization_id = ?', "c.client_id IN ({$ph})"];
        $params = array_merge([$orgId], $scopeClients);

        $assignedState = strtoupper(trim((string) ($_GET['assignedState'] ?? '')));
        if ($assignedState === 'ASSIGNED') {
            $where[] = 'c.current_owner_id IS NOT NULL';
        } elseif ($assignedState === 'UNASSIGNED') {
            $where[] = 'c.current_owner_id IS NULL';
        }

        $bucket = trim((string) ($_GET['bucket'] ?? ''));
        if ($bucket !== '') {
            $where[] = 'c.bucket = ?';
            $params[] = $bucket;
        }
        $city = trim((string) ($_GET['city'] ?? ''));
        if ($city !== '') {
            $where[] = 'c.city = ?';
            $params[] = $city;
        }
        $rawExec = !empty($_GET['executiveId']) ? (int) $_GET['executiveId'] : null;
        $executiveId = $assignedState === 'UNASSIGNED' ? null : $rawExec;
        if ($executiveId !== null) {
            $where[] = 'c.current_owner_id = ?';
            $params[] = $executiveId;
        }

        $paidState = strtoupper(trim((string) ($_GET['paidState'] ?? '')));
        if ($paidState === 'FULLY_SETTLED' || $paidState === 'PAID') {
            $where[] = self::FULLY_SETTLED_EXPR;
        } elseif ($paidState === 'PARTIALLY_PAID') {
            $where[] = self::PARTIALLY_PAID_EXPR;
        } elseif ($paidState === 'PENDING_SETTLEMENT_REVIEW' || $paidState === 'PENDING_SETTLEMENT') {
            $where[] = self::PENDING_SETTLEMENT_EXPR;
        } elseif ($paidState === 'UNPAID') {
            $where[] = self::UNPAID_CASE_EXPR;
        } elseif ($paidState === 'NOT_SETTLED') {
            $where[] = '(NOT ' . self::FULLY_SETTLED_EXPR . ')';
        } elseif ($paidState === 'DISCREPANCY') {
            $where[] = 'c.settlement_discrepancy_flag = 1';
        }

        $whereSql = implode(' AND ', $where);
        $fs = self::FULLY_SETTLED_EXPR;
        $pp = self::PARTIALLY_PAID_EXPR;
        $uc = self::UNPAID_CASE_EXPR;
        $ps = self::PENDING_SETTLEMENT_EXPR;
        $pr = self::PENDING_REVIEW_CASE_EXPR;

        $caseKpiStmt = $pdo->prepare(
            "SELECT
                COUNT(*) AS totalCases,
                COALESCE(SUM(c.principal_outstanding), 0) AS totalPosDec,
                SUM(CASE WHEN c.current_owner_id IS NOT NULL THEN 1 ELSE 0 END) AS assignedCases,
                COALESCE(SUM(CASE WHEN c.current_owner_id IS NOT NULL THEN c.principal_outstanding ELSE 0 END), 0) AS assignedPosDec,
                SUM(CASE WHEN c.current_owner_id IS NULL THEN 1 ELSE 0 END) AS unassignedCases,
                COALESCE(SUM(CASE WHEN c.current_owner_id IS NULL THEN c.principal_outstanding ELSE 0 END), 0) AS unassignedPosDec,
                SUM(CASE WHEN {$fs} THEN 1 ELSE 0 END) AS fullySettledCases,
                COALESCE(SUM(CASE WHEN {$fs} THEN c.principal_outstanding ELSE 0 END), 0) AS fullySettledPosDec,
                SUM(CASE WHEN {$pp} THEN 1 ELSE 0 END) AS partiallyPaidCases,
                COALESCE(SUM(CASE WHEN {$pp} THEN c.principal_outstanding ELSE 0 END), 0) AS partiallyPaidPosDec,
                SUM(CASE WHEN {$uc} THEN 1 ELSE 0 END) AS unpaidCases,
                COALESCE(SUM(CASE WHEN {$uc} THEN c.principal_outstanding ELSE 0 END), 0) AS unpaidPosDec,
                SUM(CASE WHEN {$ps} THEN 1 ELSE 0 END) AS pendingSettlementReviewCases,
                COALESCE(SUM(CASE WHEN {$ps} THEN c.principal_outstanding ELSE 0 END), 0) AS pendingSettlementReviewPosDec,
                SUM(CASE WHEN c.settlement_discrepancy_flag = 1 THEN 1 ELSE 0 END) AS discrepancyCasesCount,
                SUM(CASE WHEN c.case_status = 'Ready to Assign' THEN 1 ELSE 0 END) AS readyToAssignCases,
                COALESCE(SUM(CASE WHEN c.case_status = 'Ready to Assign' THEN c.principal_outstanding ELSE 0 END), 0) AS readyToAssignPosDec,
                SUM(CASE WHEN c.case_status IN ('Rollback Assigned', 'Rollback Closed') THEN 1 ELSE 0 END) AS rollbackCases,
                COALESCE(SUM(CASE WHEN c.case_status IN ('Rollback Assigned', 'Rollback Closed') THEN c.principal_outstanding ELSE 0 END), 0) AS rollbackPosDec,
                SUM(CASE WHEN c.case_status = 'Restricted / Under Review' THEN 1 ELSE 0 END) AS restrictedCases,
                COALESCE(SUM(CASE WHEN c.case_status = 'Restricted / Under Review' THEN c.principal_outstanding ELSE 0 END), 0) AS restrictedPosDec
             FROM cases c
             WHERE {$whereSql}"
        );
        $caseKpiStmt->execute($params);
        $ck = $caseKpiStmt->fetch() ?: [];

        $payKpiStmt = $pdo->prepare(
            "SELECT
                COALESCE(SUM(CASE WHEN pt.decision = 'PAID' AND pt.payment_type = 'DAC' THEN pt.amount ELSE 0 END), 0) AS totalDacDec,
                COALESCE(SUM(CASE WHEN pt.decision = 'PAID' AND pt.payment_type = 'ECS' THEN pt.amount ELSE 0 END), 0) AS totalEcsDec,
                COALESCE(SUM(CASE WHEN pt.decision = 'PAID' AND pt.payment_type = 'SPECIAL' THEN pt.amount ELSE 0 END), 0) AS totalSpecialDec,
                SUM(CASE WHEN pt.decision = 'PENDING_REVIEW' THEN 1 ELSE 0 END) AS pendingPaymentDecisionsCount,
                SUM(CASE WHEN pt.attribution_status != 'ATTRIBUTED' THEN 1 ELSE 0 END) AS unattributedPaymentsCount
             FROM payment_transactions pt
             WHERE pt.organization_id = ? AND pt.case_id IN (SELECT c.id FROM cases c WHERE {$whereSql})"
        );
        $payKpiStmt->execute(array_merge([$orgId], $params));
        $pk = $payKpiStmt->fetch() ?: [];

        $relStmt = $pdo->prepare(
            "SELECT COUNT(*) FROM case_release_requests rr JOIN cases c ON c.id = rr.case_id WHERE rr.status = 'PENDING' AND {$whereSql}"
        );
        $relStmt->execute($params);
        $releaseRequestsCount = (int) $relStmt->fetchColumn();

        $aeStmt = $pdo->prepare("SELECT COUNT(*) FROM users WHERE organization_id = ? AND role_code = 'EMPLOYEE' AND is_active = 1");
        $aeStmt->execute([$orgId]);
        $activeExecutives = (int) $aeStmt->fetchColumn();

        // Facets
        $facetWhere = ['c.organization_id = ?', "c.client_id IN ({$ph})"];
        $facetParams = array_merge([$orgId], $scopeClients);
        if ($assignedState === 'ASSIGNED') {
            $facetWhere[] = 'c.current_owner_id IS NOT NULL';
        } elseif ($assignedState === 'UNASSIGNED') {
            $facetWhere[] = 'c.current_owner_id IS NULL';
        }

        $bStmt = $pdo->prepare(
            'SELECT DISTINCT c.bucket FROM cases c WHERE ' . implode(' AND ', $facetWhere) . " AND c.bucket IS NOT NULL AND c.bucket != '' ORDER BY c.bucket ASC"
        );
        $bStmt->execute($facetParams);
        $buckets = array_map(static fn($r) => (string) $r['bucket'], $bStmt->fetchAll());

        $cityWhere = $facetWhere;
        $cityParams = $facetParams;
        if ($bucket !== '') {
            $cityWhere[] = 'c.bucket = ?';
            $cityParams[] = $bucket;
        }
        $cStmt = $pdo->prepare(
            'SELECT DISTINCT c.city FROM cases c WHERE ' . implode(' AND ', $cityWhere) . " AND c.city IS NOT NULL AND c.city != '' ORDER BY c.city ASC"
        );
        $cStmt->execute($cityParams);
        $cities = array_map(static fn($r) => (string) $r['city'], $cStmt->fetchAll());

        $executives = [];
        if ($assignedState === 'ASSIGNED') {
            $execWhere = array_merge($cityWhere, ['c.current_owner_id IS NOT NULL']);
            $execParams = $cityParams;
            if ($city !== '') {
                $execWhere[] = 'c.city = ?';
                $execParams[] = $city;
            }
            $exStmt = $pdo->prepare(
                'SELECT DISTINCT u.id, u.name FROM cases c JOIN users u ON u.id = c.current_owner_id WHERE ' . implode(' AND ', $execWhere) . ' ORDER BY u.name ASC'
            );
            $exStmt->execute($execParams);
            $executives = array_map(static fn($r) => ['id' => (int) $r['id'], 'name' => (string) $r['name']], $exStmt->fetchAll());
        }

        $hierarchyLevel = 'ALLOCATION_STATE';
        $groupExpr = "CASE WHEN c.current_owner_id IS NOT NULL THEN 'Assigned' ELSE 'Unassigned' END";
        $joinClause = '';
        if ($assignedState !== '' && $bucket === '') {
            $hierarchyLevel = 'BUCKET';
            $groupExpr = "COALESCE(NULLIF(c.bucket, ''), 'Unspecified')";
        } elseif ($bucket !== '' && $city === '') {
            $hierarchyLevel = 'CITY';
            $groupExpr = "COALESCE(NULLIF(c.city, ''), 'Unspecified')";
        } elseif ($city !== '' && $assignedState !== 'UNASSIGNED' && $executiveId === null) {
            $hierarchyLevel = 'EXECUTIVE';
            $joinClause = 'LEFT JOIN users u ON u.id = c.current_owner_id';
            $groupExpr = "COALESCE(u.name, 'Unassigned')";
        } elseif ($executiveId !== null || ($city !== '' && $assignedState === 'UNASSIGNED')) {
            $hierarchyLevel = 'SETTLEMENT_STATE';
            $groupExpr = "CASE WHEN {$fs} THEN 'FULLY_SETTLED' WHEN {$ps} THEN 'PENDING_SETTLEMENT_REVIEW' WHEN {$pp} THEN 'PARTIALLY_PAID' ELSE 'UNPAID' END";
        }

        $bdStmt = $pdo->prepare(
            "SELECT {$groupExpr} AS label,
                    COUNT(*) AS totalCases,
                    COALESCE(SUM(c.principal_outstanding), 0) AS totalPosDec,
                    SUM(CASE WHEN {$fs} THEN 1 ELSE 0 END) AS paidCases,
                    COALESCE(SUM(CASE WHEN {$fs} THEN c.principal_outstanding ELSE 0 END), 0) AS paidPosDec,
                    SUM(CASE WHEN {$pp} THEN 1 ELSE 0 END) AS partiallyPaidCases,
                    COALESCE(SUM(CASE WHEN {$pp} THEN c.principal_outstanding ELSE 0 END), 0) AS partiallyPaidPosDec,
                    SUM(CASE WHEN {$uc} THEN 1 ELSE 0 END) AS unpaidCases,
                    COALESCE(SUM(CASE WHEN {$uc} THEN c.principal_outstanding ELSE 0 END), 0) AS unpaidPosDec,
                    SUM(CASE WHEN {$pr} THEN 1 ELSE 0 END) AS pendingReviewCases,
                    COALESCE(SUM(CASE WHEN {$pr} THEN c.principal_outstanding ELSE 0 END), 0) AS pendingReviewPosDec
             FROM cases c
             {$joinClause}
             WHERE {$whereSql}
             GROUP BY {$groupExpr}
             ORDER BY totalPosDec DESC"
        );
        $bdStmt->execute($params);
        $execLookup = [];
        if ($hierarchyLevel === 'EXECUTIVE') {
            foreach ($executives as $e) {
                $execLookup[$e['name']] = $e['id'];
            }
        }
        $cleanBreakdown = array_map(static function (array $row) use ($hierarchyLevel, $execLookup): array {
            $lbl = (string) $row['label'];
            return [
                'label' => $lbl,
                'executiveId' => $hierarchyLevel === 'EXECUTIVE' ? ($execLookup[$lbl] ?? null) : null,
                'totalCases' => (int) ($row['totalCases'] ?? 0),
                'totalPosPaise' => Money::decimalToPaise($row['totalPosDec'] ?? '0'),
                'paidCases' => (int) ($row['paidCases'] ?? 0),
                'paidPosPaise' => Money::decimalToPaise($row['paidPosDec'] ?? '0'),
                'partiallyPaidCases' => (int) ($row['partiallyPaidCases'] ?? 0),
                'partiallyPaidPosPaise' => Money::decimalToPaise($row['partiallyPaidPosDec'] ?? '0'),
                'unpaidCases' => (int) ($row['unpaidCases'] ?? 0),
                'unpaidPosPaise' => Money::decimalToPaise($row['unpaidPosDec'] ?? '0'),
                'pendingReviewCases' => (int) ($row['pendingReviewCases'] ?? 0),
                'pendingReviewPosPaise' => Money::decimalToPaise($row['pendingReviewPosDec'] ?? '0'),
            ];
        }, $bdStmt->fetchAll());

        $rbStmt = $pdo->prepare(
            "SELECT ab.id, ab.method, ab.import_method, ab.total_cases, ab.total_pos, ab.status, ab.created_at,
                    u.name AS operator_name, cl.name AS client_name
             FROM allocation_batches ab
             JOIN users u ON u.id = ab.operator_id
             JOIN clients cl ON cl.id = ab.client_id
             WHERE ab.organization_id = ? AND ab.client_id IN ({$ph})
             ORDER BY ab.id DESC LIMIT 6"
        );
        $rbStmt->execute(array_merge([$orgId], $scopeClients));
        $recentBatches = array_map(static function (array $b): array {
            $b['id'] = (int) $b['id'];
            $b['total_cases'] = (int) $b['total_cases'];
            $b['total_pos_paise'] = Money::decimalToPaise($b['total_pos']);
            unset($b['total_pos']);
            $b['created_at'] = Time::dbToIso((string) $b['created_at']);
            return $b;
        }, $rbStmt->fetchAll());

        $fsPaise = Money::decimalToPaise($ck['fullySettledPosDec'] ?? '0');

        Response::json([
            'kpis' => [
                'totalCases' => (int) ($ck['totalCases'] ?? 0),
                'totalPosPaise' => Money::decimalToPaise($ck['totalPosDec'] ?? '0'),
                'assignedCases' => (int) ($ck['assignedCases'] ?? 0),
                'assignedPosPaise' => Money::decimalToPaise($ck['assignedPosDec'] ?? '0'),
                'unassignedCases' => (int) ($ck['unassignedCases'] ?? 0),
                'unassignedPosPaise' => Money::decimalToPaise($ck['unassignedPosDec'] ?? '0'),
                'paidCases' => (int) ($ck['fullySettledCases'] ?? 0),
                'paidPosPaise' => $fsPaise,
                'fullySettledCases' => (int) ($ck['fullySettledCases'] ?? 0),
                'fullySettledPosPaise' => $fsPaise,
                'partiallyPaidCases' => (int) ($ck['partiallyPaidCases'] ?? 0),
                'partiallyPaidPosPaise' => Money::decimalToPaise($ck['partiallyPaidPosDec'] ?? '0'),
                'unpaidCases' => (int) ($ck['unpaidCases'] ?? 0),
                'unpaidPosPaise' => Money::decimalToPaise($ck['unpaidPosDec'] ?? '0'),
                'pendingSettlementReviewCases' => (int) ($ck['pendingSettlementReviewCases'] ?? 0),
                'pendingSettlementReviewPosPaise' => Money::decimalToPaise($ck['pendingSettlementReviewPosDec'] ?? '0'),
                'discrepancyCasesCount' => (int) ($ck['discrepancyCasesCount'] ?? 0),
                'readyToAssignCases' => (int) ($ck['readyToAssignCases'] ?? 0),
                'readyToAssignPosPaise' => Money::decimalToPaise($ck['readyToAssignPosDec'] ?? '0'),
                'releaseRequestsCount' => $releaseRequestsCount,
                'rollbackCases' => (int) ($ck['rollbackCases'] ?? 0),
                'rollbackPosPaise' => Money::decimalToPaise($ck['rollbackPosDec'] ?? '0'),
                'restrictedCases' => (int) ($ck['restrictedCases'] ?? 0),
                'restrictedPosPaise' => Money::decimalToPaise($ck['restrictedPosDec'] ?? '0'),
                'totalDacPaise' => Money::decimalToPaise($pk['totalDacDec'] ?? '0'),
                'totalEcsPaise' => Money::decimalToPaise($pk['totalEcsDec'] ?? '0'),
                'totalSpecialPaise' => Money::decimalToPaise($pk['totalSpecialDec'] ?? '0'),
                'pendingPaymentDecisionsCount' => (int) ($pk['pendingPaymentDecisionsCount'] ?? 0),
                'unattributedPaymentsCount' => (int) ($pk['unattributedPaymentsCount'] ?? 0),
                'activeClients' => count($scopeClients),
                'activeExecutives' => $activeExecutives,
            ],
            'facets' => ['buckets' => $buckets, 'cities' => $cities, 'executives' => $executives],
            'hierarchyLevel' => $hierarchyLevel,
            'breakdownRows' => $cleanBreakdown,
            'recentBatches' => $recentBatches,
        ]);
    }

    public static function employeeDashboard(PDO $pdo, array $user): never
    {
        $scopeRes = self::resolveClientScope($pdo, $user);
        if ($scopeRes['error'] !== null) {
            Response::error($scopeRes['error'], 403);
        }
        $scopeClients = $scopeRes['scopeClients'];
        if (count($scopeClients) === 0) {
            Response::json([
                'kpis' => [
                    'myActiveCases' => 0, 'myActivePosPaise' => 0, 'myDacCollectionPaise' => 0,
                    'myEcsPaise' => 0, 'mySpecialPaise' => 0, 'myPendingReleaseRequests' => 0,
                    'myIncomingTransferRequests' => 0, 'myRollbackCases' => 0,
                ],
                'bucketBreakdown' => [],
                'recentPayments' => [],
            ]);
        }

        $orgId = (int) $user['organization_id'];
        $uid = (int) $user['id'];
        $ph = Database::placeholders($scopeClients);

        $asStmt = $pdo->prepare(
            "SELECT COUNT(*) AS cnt, COALESCE(SUM(principal_outstanding), 0) AS posDec
             FROM cases
             WHERE organization_id = ? AND client_id IN ({$ph})
               AND current_owner_id = ? AND case_status IN ('Active', 'Release Requested')"
        );
        $asStmt->execute(array_merge([$orgId], $scopeClients, [$uid]));
        $activeStats = $asStmt->fetch() ?: [];

        $psStmt = $pdo->prepare(
            "SELECT
                COALESCE(SUM(CASE WHEN decision = 'PAID' AND payment_type = 'DAC' THEN amount ELSE 0 END), 0) AS dacDec,
                COALESCE(SUM(CASE WHEN decision = 'PAID' AND payment_type = 'ECS' THEN amount ELSE 0 END), 0) AS ecsDec,
                COALESCE(SUM(CASE WHEN decision = 'PAID' AND payment_type = 'SPECIAL' THEN amount ELSE 0 END), 0) AS splDec
             FROM payment_transactions
             WHERE organization_id = ? AND client_id IN ({$ph}) AND attributed_owner_id = ?"
        );
        $psStmt->execute(array_merge([$orgId], $scopeClients, [$uid]));
        $payStats = $psStmt->fetch() ?: [];

        $relStmt = $pdo->prepare("SELECT COUNT(*) FROM case_release_requests WHERE organization_id = ? AND client_id IN ({$ph}) AND employee_id = ? AND status = 'PENDING'");
        $relStmt->execute(array_merge([$orgId], $scopeClients, [$uid]));
        $relCnt = (int) $relStmt->fetchColumn();

        $trfStmt = $pdo->prepare("SELECT COUNT(*) FROM case_transfer_requests WHERE organization_id = ? AND client_id IN ({$ph}) AND receiving_employee_id = ? AND status = 'PENDING_ACCEPTANCE'");
        $trfStmt->execute(array_merge([$orgId], $scopeClients, [$uid]));
        $trfCnt = (int) $trfStmt->fetchColumn();

        $rbStmt = $pdo->prepare("SELECT COUNT(*) FROM rollback_cases WHERE organization_id = ? AND client_id IN ({$ph}) AND rollback_owner_id = ? AND rollback_status != 'CLOSED'");
        $rbStmt->execute(array_merge([$orgId], $scopeClients, [$uid]));
        $rbCnt = (int) $rbStmt->fetchColumn();

        $bbStmt = $pdo->prepare(
            "SELECT COALESCE(NULLIF(bucket, ''), 'Unspecified') AS bucket,
                    COUNT(*) AS case_count,
                    COALESCE(SUM(principal_outstanding), 0) AS posDec
             FROM cases
             WHERE organization_id = ? AND client_id IN ({$ph})
               AND current_owner_id = ? AND case_status IN ('Active', 'Release Requested')
             GROUP BY COALESCE(NULLIF(bucket, ''), 'Unspecified')
             ORDER BY posDec DESC"
        );
        $bbStmt->execute(array_merge([$orgId], $scopeClients, [$uid]));
        $bucketBreakdown = array_map(static fn(array $r) => [
            'bucket' => (string) $r['bucket'],
            'case_count' => (int) $r['case_count'],
            'pos_paise' => Money::decimalToPaise($r['posDec']),
        ], $bbStmt->fetchAll());

        $rpStmt = $pdo->prepare(
            "SELECT pt.id, pt.agreement_id, pt.source_reference, pt.amount, pt.payment_type,
                    pt.actual_payment_at, pt.decision, c.customer_name, cl.name AS client_name
             FROM payment_transactions pt
             JOIN cases c ON c.id = pt.case_id
             JOIN clients cl ON cl.id = pt.client_id
             WHERE pt.organization_id = ? AND pt.client_id IN ({$ph}) AND pt.attributed_owner_id = ?
             ORDER BY pt.actual_payment_at DESC LIMIT 8"
        );
        $rpStmt->execute(array_merge([$orgId], $scopeClients, [$uid]));
        $recentPayments = array_map(static fn(array $r) => [
            'id' => (int) $r['id'],
            'agreement_id' => (string) $r['agreement_id'],
            'source_reference' => (string) $r['source_reference'],
            'amount_paise' => Money::decimalToPaise($r['amount']),
            'payment_type' => (string) $r['payment_type'],
            'actual_payment_at' => Time::dbToIso((string) $r['actual_payment_at']),
            'decision' => (string) $r['decision'],
            'customer_name' => (string) $r['customer_name'],
            'client_name' => (string) $r['client_name'],
        ], $rpStmt->fetchAll());

        Response::json([
            'kpis' => [
                'myActiveCases' => (int) ($activeStats['cnt'] ?? 0),
                'myActivePosPaise' => Money::decimalToPaise($activeStats['posDec'] ?? '0'),
                'myDacCollectionPaise' => Money::decimalToPaise($payStats['dacDec'] ?? '0'),
                'myEcsPaise' => Money::decimalToPaise($payStats['ecsDec'] ?? '0'),
                'mySpecialPaise' => Money::decimalToPaise($payStats['splDec'] ?? '0'),
                'myPendingReleaseRequests' => $relCnt,
                'myIncomingTransferRequests' => $trfCnt,
                'myRollbackCases' => $rbCnt,
            ],
            'bucketBreakdown' => $bucketBreakdown,
            'recentPayments' => $recentPayments,
        ]);
    }

    public static function catalog(array $user): never
    {
        Security::requireManagement($user);
        Response::json(['reports' => self::REPORT_CATALOG]);
    }

    private static function fmtInr(int $paise): string
    {
        return '₹' . number_format($paise / 100, 2, '.', ',');
    }

    public static function intelligence(PDO $pdo, array $user): never
    {
        Security::requireManagement($user);
        $scopeRes = self::resolveClientScope($pdo, $user);
        if ($scopeRes['error'] !== null) {
            Response::error($scopeRes['error'], 403);
        }
        $scopeClients = $scopeRes['scopeClients'];
        if (count($scopeClients) === 0) {
            Response::json(['insights' => [], 'generatedAt' => Time::nowUtcIso()]);
        }

        $orgId = (int) $user['organization_id'];
        $ph = Database::placeholders($scopeClients);
        $fs = self::FULLY_SETTLED_EXPR;
        $insights = [];

        $s1 = $pdo->prepare(
            "SELECT COALESCE(NULLIF(c.city, ''), 'Unspecified') AS city,
                    COUNT(*) AS cnt, COALESCE(SUM(c.principal_outstanding), 0) AS posDec
             FROM cases c
             WHERE c.organization_id = ? AND c.client_id IN ({$ph}) AND (NOT {$fs})
             GROUP BY COALESCE(NULLIF(c.city, ''), 'Unspecified')
             ORDER BY posDec DESC LIMIT 1"
        );
        $s1->execute(array_merge([$orgId], $scopeClients));
        $topCity = $s1->fetch();
        if ($topCity && (int) $topCity['cnt'] > 0) {
            $a1 = $pdo->prepare(
                "SELECT c.agreement_id FROM cases c
                 WHERE c.organization_id = ? AND c.client_id IN ({$ph})
                   AND COALESCE(NULLIF(c.city, ''), 'Unspecified') = ? AND (NOT {$fs})
                 ORDER BY c.principal_outstanding DESC LIMIT 30"
            );
            $a1->execute(array_merge([$orgId], $scopeClients, [(string) $topCity['city']]));
            $posPaise = Money::decimalToPaise($topCity['posDec']);
            $insights[] = [
                'id' => 'top-unpaid-city',
                'category' => 'Verified Fact',
                'title' => "Highest Unsettled POS Concentration: {$topCity['city']}",
                'summary' => "{$topCity['cnt']} unsettled unique cases (excluding Management-confirmed FULLY_SETTLED) carry " . self::fmtInr($posPaise) . " POS in {$topCity['city']}.",
                'metricValue' => "{$topCity['cnt']} cases",
                'agreementIds' => $a1->fetchAll(PDO::FETCH_COLUMN),
            ];
        }

        $s2 = $pdo->prepare(
            "SELECT COALESCE(NULLIF(c.bucket, ''), 'Unspecified') AS bucket,
                    COUNT(*) AS cnt, COALESCE(SUM(c.principal_outstanding), 0) AS posDec
             FROM cases c
             WHERE c.organization_id = ? AND c.client_id IN ({$ph})
             GROUP BY COALESCE(NULLIF(c.bucket, ''), 'Unspecified')
             ORDER BY cnt DESC LIMIT 1"
        );
        $s2->execute(array_merge([$orgId], $scopeClients));
        $topBucket = $s2->fetch();
        if ($topBucket && (int) $topBucket['cnt'] > 0) {
            $a2 = $pdo->prepare(
                "SELECT agreement_id FROM cases WHERE organization_id = ? AND client_id IN ({$ph})
                   AND COALESCE(NULLIF(bucket, ''), 'Unspecified') = ?
                 ORDER BY principal_outstanding DESC LIMIT 30"
            );
            $a2->execute(array_merge([$orgId], $scopeClients, [(string) $topBucket['bucket']]));
            $posPaise = Money::decimalToPaise($topBucket['posDec']);
            $insights[] = [
                'id' => 'largest-bucket',
                'category' => 'Verified Fact',
                'title' => "Largest Delinquency Bucket: {$topBucket['bucket']}",
                'summary' => "Bucket {$topBucket['bucket']} accounts for {$topBucket['cnt']} unique cases with " . self::fmtInr($posPaise) . ' POS.',
                'metricValue' => "{$topBucket['cnt']} cases",
                'agreementIds' => $a2->fetchAll(PDO::FETCH_COLUMN),
            ];
        }

        $s3 = $pdo->prepare(
            "SELECT u.id, u.name, COUNT(*) AS tx_cnt, COALESCE(SUM(pt.amount), 0) AS dacDec
             FROM payment_transactions pt
             JOIN users u ON u.id = pt.attributed_owner_id
             WHERE pt.organization_id = ? AND pt.client_id IN ({$ph})
               AND pt.decision = 'PAID' AND pt.payment_type = 'DAC'
             GROUP BY u.id, u.name
             ORDER BY dacDec DESC LIMIT 1"
        );
        $s3->execute(array_merge([$orgId], $scopeClients));
        $topDac = $s3->fetch();
        if ($topDac && Money::decimalToPaise($topDac['dacDec']) > 0) {
            $dacPaise = Money::decimalToPaise($topDac['dacDec']);
            $a3 = $pdo->prepare(
                "SELECT DISTINCT agreement_id FROM payment_transactions
                 WHERE organization_id = ? AND client_id IN ({$ph}) AND attributed_owner_id = ?
                   AND decision = 'PAID' AND payment_type = 'DAC'
                 LIMIT 30"
            );
            $a3->execute(array_merge([$orgId], $scopeClients, [(int) $topDac['id']]));
            $insights[] = [
                'id' => 'top-dac-exec',
                'category' => 'Verified Fact',
                'title' => "Top Attributed DAC Performer: {$topDac['name']}",
                'summary' => "{$topDac['name']} holds " . self::fmtInr($dacPaise) . " confirmed Paid DAC across {$topDac['tx_cnt']} transaction(s) (ECS & Special excluded).",
                'metricValue' => self::fmtInr($dacPaise),
                'agreementIds' => $a3->fetchAll(PDO::FETCH_COLUMN),
            ];
        }

        $wStmt = $pdo->prepare(
            "SELECT u.id, u.name, COUNT(c.id) AS active_cases,
                    COALESCE(SUM(c.principal_outstanding), 0) AS activePosDec
             FROM users u
             LEFT JOIN cases c ON c.current_owner_id = u.id
               AND c.organization_id = ? AND c.client_id IN ({$ph})
               AND c.case_status IN ('Active', 'Release Requested')
             WHERE u.organization_id = ? AND u.role_code = 'EMPLOYEE' AND u.is_active = 1
             GROUP BY u.id, u.name
             ORDER BY activePosDec DESC"
        );
        $wStmt->execute(array_merge([$orgId], $scopeClients, [$orgId]));
        $workloads = $wStmt->fetchAll();
        if (count($workloads) >= 2) {
            $maxE = $workloads[0];
            $minE = $workloads[count($workloads) - 1];
            $maxPos = Money::decimalToPaise($maxE['activePosDec']);
            $minPos = Money::decimalToPaise($minE['activePosDec']);
            $spread = $maxPos - $minPos;
            if ($spread > 0) {
                $aw = $pdo->prepare(
                    "SELECT agreement_id FROM cases WHERE organization_id = ? AND client_id IN ({$ph}) AND current_owner_id = ? ORDER BY principal_outstanding DESC LIMIT 20"
                );
                $aw->execute(array_merge([$orgId], $scopeClients, [(int) $maxE['id']]));
                $insights[] = [
                    'id' => 'workload-imbalance',
                    'category' => 'Calculated Indicator',
                    'title' => 'Active POS Workload Spread Between Executives',
                    'summary' => "{$maxE['name']} carries " . self::fmtInr($maxPos) . " ({$maxE['active_cases']} cases) while {$minE['name']} carries " . self::fmtInr($minPos) . " ({$minE['active_cases']} cases).",
                    'metricValue' => 'Spread ' . self::fmtInr($spread),
                    'agreementIds' => $aw->fetchAll(PDO::FETCH_COLUMN),
                ];
            }
        }

        $ugStmt = $pdo->prepare(
            "SELECT COUNT(*) AS cnt, COALESCE(SUM(principal_outstanding), 0) AS posDec
             FROM cases WHERE organization_id = ? AND client_id IN ({$ph})
               AND current_owner_id IS NULL AND case_status IN ('Unassigned', 'Ready to Assign')"
        );
        $ugStmt->execute(array_merge([$orgId], $scopeClients));
        $ug = $ugStmt->fetch();
        if ($ug && (int) $ug['cnt'] > 0) {
            $aug = $pdo->prepare(
                "SELECT agreement_id FROM cases WHERE organization_id = ? AND client_id IN ({$ph})
                   AND current_owner_id IS NULL AND case_status IN ('Unassigned', 'Ready to Assign')
                 ORDER BY case_age_days DESC, principal_outstanding DESC LIMIT 30"
            );
            $aug->execute(array_merge([$orgId], $scopeClients));
            $ugPos = Money::decimalToPaise($ug['posDec']);
            $insights[] = [
                'id' => 'unassigned-gap',
                'category' => 'Suggested Action',
                'title' => "Distribute {$ug['cnt']} Unassigned / Ready-to-Assign Cases via POS-Balanced Engine",
                'summary' => self::fmtInr($ugPos) . ' POS is currently unassigned. Management review recommended using POS-Balanced or Bucket-Wise Smart Allocation.',
                'metricValue' => "{$ug['cnt']} eligible",
                'agreementIds' => $aug->fetchAll(PDO::FETCH_COLUMN),
                'actionTarget' => 'allocation',
            ];
        }

        $discStmt = $pdo->prepare("SELECT agreement_id FROM cases WHERE organization_id = ? AND client_id IN ({$ph}) AND settlement_discrepancy_flag = 1 LIMIT 30");
        $discStmt->execute(array_merge([$orgId], $scopeClients));
        $discAggs = $discStmt->fetchAll(PDO::FETCH_COLUMN);
        if (count($discAggs) > 0) {
            $insights[] = [
                'id' => 'settlement-discrepancies',
                'category' => 'Incomplete Data',
                'title' => 'Settlement Discrepancy Flags Awaiting Management Review',
                'summary' => count($discAggs) . ' FULLY_SETTLED case(s) recorded payment reversals or UNPAID overrides and require explicit Management settlement downgrade confirmation.',
                'metricValue' => count($discAggs) . ' flagged',
                'agreementIds' => $discAggs,
                'actionTarget' => 'payments',
            ];
        }

        $unattrStmt = $pdo->prepare("SELECT agreement_id FROM payment_transactions WHERE organization_id = ? AND client_id IN ({$ph}) AND attribution_status != 'ATTRIBUTED' LIMIT 30");
        $unattrStmt->execute(array_merge([$orgId], $scopeClients));
        $unattrAggs = $unattrStmt->fetchAll(PDO::FETCH_COLUMN);

        $pendStmt = $pdo->prepare("SELECT agreement_id FROM payment_transactions WHERE organization_id = ? AND client_id IN ({$ph}) AND decision = 'PENDING_REVIEW' LIMIT 30");
        $pendStmt->execute(array_merge([$orgId], $scopeClients));
        $pendAggs = $pendStmt->fetchAll(PDO::FETCH_COLUMN);

        if (count($unattrAggs) > 0 || count($pendAggs) > 0) {
            $insights[] = [
                'id' => 'incomplete-payments',
                'category' => 'Incomplete Data',
                'title' => 'Payment Attribution Exceptions & Pending Management Decisions',
                'summary' => count($pendAggs) . ' payment(s) await Management Paid/Unpaid decision and ' . count($unattrAggs) . ' payment(s) have unattributed/missing ownership intervals requiring explicit resolution.',
                'metricValue' => (count($pendAggs) + count($unattrAggs)) . ' txns',
                'agreementIds' => array_values(array_unique(array_merge($unattrAggs, $pendAggs))),
                'actionTarget' => 'payments',
            ];
        }

        $noContactStmt = $pdo->prepare("SELECT agreement_id FROM cases WHERE organization_id = ? AND client_id IN ({$ph}) AND case_status = 'Active' AND last_contact_at IS NULL LIMIT 30");
        $noContactStmt->execute(array_merge([$orgId], $scopeClients));
        $noContactAggs = $noContactStmt->fetchAll(PDO::FETCH_COLUMN);
        if (count($noContactAggs) > 0) {
            $insights[] = [
                'id' => 'low-contact-active',
                'category' => 'Incomplete Data',
                'title' => 'Active Cases Without Recorded Contact Follow-Up',
                'summary' => count($noContactAggs) . ' active case(s) have no logged follow-up timestamp yet; attribution and collection velocity remain incomplete until feedback is logged.',
                'metricValue' => count($noContactAggs) . ' cases',
                'agreementIds' => $noContactAggs,
                'actionTarget' => 'cases',
            ];
        }

        Response::json(['insights' => $insights, 'generatedAt' => Time::nowUtcIso()]);
    }

    private static function buildDateWhere(string $col, string $startDate, string $endDate, array &$params): string
    {
        $clauses = [];
        if ($startDate !== '') {
            $clauses[] = "{$col} >= ?";
            $params[] = "{$startDate} 00:00:00.000";
        }
        if ($endDate !== '') {
            $clauses[] = "{$col} <= ?";
            $params[] = "{$endDate} 23:59:59.999";
        }
        return count($clauses) > 0 ? 'AND ' . implode(' AND ', $clauses) : '';
    }

    private static function historicalAttrExpr(string $attr): string
    {
        $fallback = $attr === 'city' ? 'c.city' : 'c.bucket';
        return "COALESCE(NULLIF(COALESCE(
            (SELECT ah.new_value FROM case_attributes_history ah
             WHERE ah.case_id = c.id AND ah.attribute_name = '{$attr}' AND ah.effective_from <= pt.actual_payment_at
             ORDER BY ah.effective_from DESC, ah.id DESC LIMIT 1),
            (SELECT ah.old_value FROM case_attributes_history ah
             WHERE ah.case_id = c.id AND ah.attribute_name = '{$attr}' AND ah.effective_from > pt.actual_payment_at
             ORDER BY ah.effective_from ASC, ah.id ASC LIMIT 1),
            {$fallback}
        ), ''), 'Unspecified')";
    }

    private static function convertMoneyCols(array $rows, array $decToPaiseMap, array $intCols = [], array $dateCols = []): array
    {
        return array_map(static function (array $r) use ($decToPaiseMap, $intCols, $dateCols): array {
            $aggStr = isset($r['agg_csv']) ? (string) $r['agg_csv'] : '';
            $aggs = $aggStr !== '' ? array_slice(array_values(array_unique(array_filter(explode(',', $aggStr)))), 0, 500) : [];
            unset($r['agg_csv']);
            foreach ($decToPaiseMap as $sqlCol => $outKey) {
                $r[$outKey] = Money::decimalToPaise($r[$sqlCol] ?? '0');
                if ($sqlCol !== $outKey) {
                    unset($r[$sqlCol]);
                }
            }
            foreach ($intCols as $ic) {
                $r[$ic] = (int) ($r[$ic] ?? 0);
            }
            foreach ($dateCols as $dc) {
                if (isset($r[$dc]) && $r[$dc] !== 'OPEN' && $r[$dc] !== '—') {
                    $r[$dc] = Time::dbToIso((string) $r[$dc]);
                }
            }
            $r['agreementIds'] = $aggs;
            return $r;
        }, $rows);
    }

    private static function executeReport(PDO $pdo, string $reportKey, int $orgId, array $scopeClients, string $startDate, string $endDate): ?array
    {
        $def = null;
        foreach (self::REPORT_CATALOG as $item) {
            if ($item['key'] === $reportKey) {
                $def = $item;
                break;
            }
        }
        if ($def === null) {
            return null;
        }

        $ph = Database::placeholders($scopeClients);
        $fs = self::FULLY_SETTLED_EXPR;
        $pp = self::PARTIALLY_PAID_EXPR;
        $ps = self::PENDING_SETTLEMENT_EXPR;
        $uc = self::UNPAID_CASE_EXPR;

        $columns = [];
        $rows = [];

        if ($reportKey === 'city_allocation') {
            $p = array_merge([$orgId], $scopeClients);
            $dSql = self::buildDateWhere('c.created_at', $startDate, $endDate, $p);
            $columns = [
                ['key' => 'city', 'label' => 'City', 'type' => 'text'],
                ['key' => 'total_cases', 'label' => 'Total Cases', 'type' => 'number'],
                ['key' => 'total_pos_paise', 'label' => 'Total POS', 'type' => 'money'],
                ['key' => 'assigned_cases', 'label' => 'Assigned', 'type' => 'number'],
                ['key' => 'assigned_pos_paise', 'label' => 'Assigned POS', 'type' => 'money'],
                ['key' => 'unassigned_cases', 'label' => 'Unassigned', 'type' => 'number'],
                ['key' => 'unassigned_pos_paise', 'label' => 'Unassigned POS', 'type' => 'money'],
            ];
            $stmt = $pdo->prepare(
                "SELECT COALESCE(NULLIF(c.city, ''), 'Unspecified') AS city,
                        COUNT(*) AS total_cases,
                        COALESCE(SUM(c.principal_outstanding), 0) AS total_pos_paise,
                        SUM(CASE WHEN c.current_owner_id IS NOT NULL THEN 1 ELSE 0 END) AS assigned_cases,
                        COALESCE(SUM(CASE WHEN c.current_owner_id IS NOT NULL THEN c.principal_outstanding ELSE 0 END), 0) AS assigned_pos_paise,
                        SUM(CASE WHEN c.current_owner_id IS NULL THEN 1 ELSE 0 END) AS unassigned_cases,
                        COALESCE(SUM(CASE WHEN c.current_owner_id IS NULL THEN c.principal_outstanding ELSE 0 END), 0) AS unassigned_pos_paise,
                        GROUP_CONCAT(c.agreement_id) AS agg_csv
                 FROM cases c
                 WHERE c.organization_id = ? AND c.client_id IN ({$ph}) {$dSql}
                 GROUP BY city
                 ORDER BY total_pos_paise DESC"
            );
            $stmt->execute($p);
            $rows = self::convertMoneyCols($stmt->fetchAll(), ['total_pos_paise' => 'total_pos_paise', 'assigned_pos_paise' => 'assigned_pos_paise', 'unassigned_pos_paise' => 'unassigned_pos_paise'], ['total_cases', 'assigned_cases', 'unassigned_cases']);
        } elseif ($reportKey === 'bucket_allocation') {
            $p = array_merge([$orgId], $scopeClients);
            $dSql = self::buildDateWhere('c.created_at', $startDate, $endDate, $p);
            $columns = [
                ['key' => 'bucket', 'label' => 'Bucket', 'type' => 'text'],
                ['key' => 'total_cases', 'label' => 'Total Cases', 'type' => 'number'],
                ['key' => 'total_pos_paise', 'label' => 'Total POS', 'type' => 'money'],
                ['key' => 'assigned_cases', 'label' => 'Assigned', 'type' => 'number'],
                ['key' => 'unassigned_cases', 'label' => 'Unassigned', 'type' => 'number'],
            ];
            $stmt = $pdo->prepare(
                "SELECT COALESCE(NULLIF(c.bucket, ''), 'Unspecified') AS bucket,
                        COUNT(*) AS total_cases,
                        COALESCE(SUM(c.principal_outstanding), 0) AS total_pos_paise,
                        SUM(CASE WHEN c.current_owner_id IS NOT NULL THEN 1 ELSE 0 END) AS assigned_cases,
                        SUM(CASE WHEN c.current_owner_id IS NULL THEN 1 ELSE 0 END) AS unassigned_cases,
                        GROUP_CONCAT(c.agreement_id) AS agg_csv
                 FROM cases c
                 WHERE c.organization_id = ? AND c.client_id IN ({$ph}) {$dSql}
                 GROUP BY bucket
                 ORDER BY total_pos_paise DESC"
            );
            $stmt->execute($p);
            $rows = self::convertMoneyCols($stmt->fetchAll(), ['total_pos_paise' => 'total_pos_paise'], ['total_cases', 'assigned_cases', 'unassigned_cases']);
        } elseif ($reportKey === 'executive_allocation') {
            $p = array_merge([$orgId], $scopeClients, [$orgId]);
            $columns = [
                ['key' => 'executive_name', 'label' => 'Executive', 'type' => 'text'],
                ['key' => 'city', 'label' => 'Base City', 'type' => 'text'],
                ['key' => 'active_cases', 'label' => 'Active Cases', 'type' => 'number'],
                ['key' => 'active_pos_paise', 'label' => 'Active POS', 'type' => 'money'],
                ['key' => 'max_active_cases', 'label' => 'Case Capacity', 'type' => 'number'],
            ];
            $stmt = $pdo->prepare(
                "SELECT u.name AS executive_name, COALESCE(u.city, '—') AS city,
                        COUNT(c.id) AS active_cases,
                        COALESCE(SUM(c.principal_outstanding), 0) AS active_pos_paise,
                        COALESCE(cap.max_active_cases, 250) AS max_active_cases,
                        GROUP_CONCAT(c.agreement_id) AS agg_csv
                 FROM users u
                 LEFT JOIN executive_capacity_settings cap ON cap.user_id = u.id
                 LEFT JOIN cases c ON c.current_owner_id = u.id AND c.organization_id = ? AND c.client_id IN ({$ph})
                   AND c.case_status IN ('Active', 'Release Requested')
                 WHERE u.organization_id = ? AND u.role_code = 'EMPLOYEE' AND u.is_active = 1
                 GROUP BY u.id, u.name, u.city, cap.max_active_cases
                 ORDER BY active_pos_paise DESC"
            );
            $stmt->execute($p);
            $rows = self::convertMoneyCols($stmt->fetchAll(), ['active_pos_paise' => 'active_pos_paise'], ['active_cases', 'max_active_cases']);
        } elseif ($reportKey === 'city_dac' || $reportKey === 'bucket_dac') {
            $groupCol = $reportKey === 'city_dac' ? 'city' : 'bucket';
            $histExpr = self::historicalAttrExpr($groupCol);
            $p = array_merge([$orgId], $scopeClients);
            $dSql = self::buildDateWhere('pt.actual_payment_at', $startDate, $endDate, $p);
            $columns = [
                ['key' => $groupCol, 'label' => $groupCol === 'city' ? 'City' : 'Bucket', 'type' => 'text'],
                ['key' => 'dac_tx_count', 'label' => 'DAC Tx Count', 'type' => 'number'],
                ['key' => 'dac_paise', 'label' => 'Confirmed DAC', 'type' => 'money'],
                ['key' => 'ecs_paise', 'label' => 'ECS (Excluded from DAC)', 'type' => 'money'],
                ['key' => 'special_paise', 'label' => 'Special (Excluded from DAC)', 'type' => 'money'],
            ];
            $stmt = $pdo->prepare(
                "SELECT {$histExpr} AS {$groupCol},
                        SUM(CASE WHEN pt.decision = 'PAID' AND pt.payment_type = 'DAC' THEN 1 ELSE 0 END) AS dac_tx_count,
                        COALESCE(SUM(CASE WHEN pt.decision = 'PAID' AND pt.payment_type = 'DAC' THEN pt.amount ELSE 0 END), 0) AS dac_paise,
                        COALESCE(SUM(CASE WHEN pt.decision = 'PAID' AND pt.payment_type = 'ECS' THEN pt.amount ELSE 0 END), 0) AS ecs_paise,
                        COALESCE(SUM(CASE WHEN pt.decision = 'PAID' AND pt.payment_type = 'SPECIAL' THEN pt.amount ELSE 0 END), 0) AS special_paise,
                        GROUP_CONCAT(DISTINCT pt.agreement_id) AS agg_csv
                 FROM payment_transactions pt
                 JOIN cases c ON c.id = pt.case_id
                 WHERE pt.organization_id = ? AND pt.client_id IN ({$ph}) AND pt.decision = 'PAID' {$dSql}
                 GROUP BY {$groupCol}
                 ORDER BY dac_paise DESC"
            );
            $stmt->execute($p);
            $rows = self::convertMoneyCols($stmt->fetchAll(), ['dac_paise' => 'dac_paise', 'ecs_paise' => 'ecs_paise', 'special_paise' => 'special_paise'], ['dac_tx_count']);
        } elseif ($reportKey === 'executive_dac') {
            $p = array_merge([$orgId], $scopeClients);
            $dSql = self::buildDateWhere('pt.actual_payment_at', $startDate, $endDate, $p);
            $columns = [
                ['key' => 'executive_name', 'label' => 'Attributed Executive', 'type' => 'text'],
                ['key' => 'dac_tx_count', 'label' => 'Paid DAC Tx', 'type' => 'number'],
                ['key' => 'dac_paise', 'label' => 'DAC Collection', 'type' => 'money'],
                ['key' => 'ecs_paise', 'label' => 'ECS Collection', 'type' => 'money'],
                ['key' => 'special_paise', 'label' => 'Special Collection', 'type' => 'money'],
            ];
            $stmt = $pdo->prepare(
                "SELECT COALESCE(u.name, 'Unattributed Exception') AS executive_name,
                        SUM(CASE WHEN pt.decision = 'PAID' AND pt.payment_type = 'DAC' THEN 1 ELSE 0 END) AS dac_tx_count,
                        COALESCE(SUM(CASE WHEN pt.decision = 'PAID' AND pt.payment_type = 'DAC' THEN pt.amount ELSE 0 END), 0) AS dac_paise,
                        COALESCE(SUM(CASE WHEN pt.decision = 'PAID' AND pt.payment_type = 'ECS' THEN pt.amount ELSE 0 END), 0) AS ecs_paise,
                        COALESCE(SUM(CASE WHEN pt.decision = 'PAID' AND pt.payment_type = 'SPECIAL' THEN pt.amount ELSE 0 END), 0) AS special_paise,
                        GROUP_CONCAT(DISTINCT pt.agreement_id) AS agg_csv
                 FROM payment_transactions pt
                 LEFT JOIN users u ON u.id = pt.attributed_owner_id
                 WHERE pt.organization_id = ? AND pt.client_id IN ({$ph}) AND pt.decision = 'PAID' {$dSql}
                 GROUP BY executive_name
                 ORDER BY dac_paise DESC"
            );
            $stmt->execute($p);
            $rows = self::convertMoneyCols($stmt->fetchAll(), ['dac_paise' => 'dac_paise', 'ecs_paise' => 'ecs_paise', 'special_paise' => 'special_paise'], ['dac_tx_count']);
        } elseif ($reportKey === 'employee_city_collection' || $reportKey === 'employee_bucket_collection') {
            $dim = $reportKey === 'employee_city_collection' ? 'city' : 'bucket';
            $histExpr = self::historicalAttrExpr($dim);
            $p = array_merge([$orgId], $scopeClients);
            $dSql = self::buildDateWhere('pt.actual_payment_at', $startDate, $endDate, $p);
            $columns = [
                ['key' => 'executive_name', 'label' => 'Attributed Executive', 'type' => 'text'],
                ['key' => $dim, 'label' => $dim === 'city' ? 'City' : 'Bucket', 'type' => 'text'],
                ['key' => 'dac_paise', 'label' => 'DAC', 'type' => 'money'],
                ['key' => 'ecs_paise', 'label' => 'ECS', 'type' => 'money'],
                ['key' => 'special_paise', 'label' => 'Special', 'type' => 'money'],
            ];
            $stmt = $pdo->prepare(
                "SELECT COALESCE(u.name, 'Unattributed') AS executive_name,
                        {$histExpr} AS {$dim},
                        COALESCE(SUM(CASE WHEN pt.payment_type = 'DAC' THEN pt.amount ELSE 0 END), 0) AS dac_paise,
                        COALESCE(SUM(CASE WHEN pt.payment_type = 'ECS' THEN pt.amount ELSE 0 END), 0) AS ecs_paise,
                        COALESCE(SUM(CASE WHEN pt.payment_type = 'SPECIAL' THEN pt.amount ELSE 0 END), 0) AS special_paise,
                        GROUP_CONCAT(DISTINCT pt.agreement_id) AS agg_csv
                 FROM payment_transactions pt
                 JOIN cases c ON c.id = pt.case_id
                 LEFT JOIN users u ON u.id = pt.attributed_owner_id
                 WHERE pt.organization_id = ? AND pt.client_id IN ({$ph}) AND pt.decision = 'PAID' {$dSql}
                 GROUP BY executive_name, {$dim}
                 ORDER BY dac_paise DESC"
            );
            $stmt->execute($p);
            $rows = self::convertMoneyCols($stmt->fetchAll(), ['dac_paise' => 'dac_paise', 'ecs_paise' => 'ecs_paise', 'special_paise' => 'special_paise']);
        } elseif ($reportKey === 'city_bucket_collection') {
            $histCity = self::historicalAttrExpr('city');
            $histBucket = self::historicalAttrExpr('bucket');
            $p = array_merge([$orgId], $scopeClients, [$orgId], $scopeClients);
            $dSql = self::buildDateWhere('pt.actual_payment_at', $startDate, $endDate, $p);
            $columns = [
                ['key' => 'city', 'label' => 'City', 'type' => 'text'],
                ['key' => 'bucket', 'label' => 'Bucket', 'type' => 'text'],
                ['key' => 'case_count', 'label' => 'Unique Cases', 'type' => 'number'],
                ['key' => 'pos_paise', 'label' => 'Unique POS', 'type' => 'money'],
                ['key' => 'dac_paise', 'label' => 'Paid DAC', 'type' => 'money'],
                ['key' => 'ecs_paise', 'label' => 'Paid ECS', 'type' => 'money'],
                ['key' => 'special_paise', 'label' => 'Paid Special', 'type' => 'money'],
            ];
            $stmt = $pdo->prepare(
                "WITH case_agg AS (
                    SELECT COALESCE(NULLIF(c.city, ''), 'Unspecified') AS city,
                           COALESCE(NULLIF(c.bucket, ''), 'Unspecified') AS bucket,
                           COUNT(*) AS case_count,
                           COALESCE(SUM(c.principal_outstanding), 0) AS pos_paise,
                           GROUP_CONCAT(c.agreement_id) AS agg_csv
                    FROM cases c
                    WHERE c.organization_id = ? AND c.client_id IN ({$ph})
                    GROUP BY COALESCE(NULLIF(c.city, ''), 'Unspecified'), COALESCE(NULLIF(c.bucket, ''), 'Unspecified')
                 ),
                 pay_agg AS (
                    SELECT {$histCity} AS city,
                           {$histBucket} AS bucket,
                           COALESCE(SUM(CASE WHEN pt.payment_type = 'DAC' THEN pt.amount ELSE 0 END), 0) AS dac_paise,
                           COALESCE(SUM(CASE WHEN pt.payment_type = 'ECS' THEN pt.amount ELSE 0 END), 0) AS ecs_paise,
                           COALESCE(SUM(CASE WHEN pt.payment_type = 'SPECIAL' THEN pt.amount ELSE 0 END), 0) AS special_paise,
                           GROUP_CONCAT(DISTINCT pt.agreement_id) AS agg_csv
                    FROM payment_transactions pt
                    JOIN cases c ON c.id = pt.case_id
                    WHERE pt.organization_id = ? AND pt.client_id IN ({$ph}) AND pt.decision = 'PAID' {$dSql}
                    GROUP BY city, bucket
                 )
                 SELECT ca.city, ca.bucket, ca.case_count, ca.pos_paise,
                        COALESCE(pa.dac_paise, 0) AS dac_paise,
                        COALESCE(pa.ecs_paise, 0) AS ecs_paise,
                        COALESCE(pa.special_paise, 0) AS special_paise,
                        ca.agg_csv
                 FROM case_agg ca
                 LEFT JOIN pay_agg pa ON pa.city = ca.city AND pa.bucket = ca.bucket
                 UNION ALL
                 SELECT pa.city, pa.bucket, 0 AS case_count, 0 AS pos_paise,
                        pa.dac_paise, pa.ecs_paise, pa.special_paise, pa.agg_csv
                 FROM pay_agg pa
                 WHERE NOT EXISTS (SELECT 1 FROM case_agg ca WHERE ca.city = pa.city AND ca.bucket = pa.bucket)
                 ORDER BY pos_paise DESC, dac_paise DESC"
            );
            $stmt->execute($p);
            $rows = self::convertMoneyCols($stmt->fetchAll(), ['pos_paise' => 'pos_paise', 'dac_paise' => 'dac_paise', 'ecs_paise' => 'ecs_paise', 'special_paise' => 'special_paise'], ['case_count']);
        } elseif ($reportKey === 'ecs_city_bucket' || $reportKey === 'special_city_bucket') {
            $pType = $reportKey === 'ecs_city_bucket' ? 'ECS' : 'SPECIAL';
            $histCity = self::historicalAttrExpr('city');
            $histBucket = self::historicalAttrExpr('bucket');
            $p = array_merge([$orgId], $scopeClients, [$pType]);
            $dSql = self::buildDateWhere('pt.actual_payment_at', $startDate, $endDate, $p);
            $columns = [
                ['key' => 'city', 'label' => 'City', 'type' => 'text'],
                ['key' => 'bucket', 'label' => 'Bucket', 'type' => 'text'],
                ['key' => 'tx_count', 'label' => "{$pType} Tx Count", 'type' => 'number'],
                ['key' => 'amount_paise', 'label' => "Paid {$pType} Amount", 'type' => 'money'],
            ];
            $stmt = $pdo->prepare(
                "SELECT {$histCity} AS city, {$histBucket} AS bucket,
                        COUNT(*) AS tx_count,
                        COALESCE(SUM(pt.amount), 0) AS amount_paise,
                        GROUP_CONCAT(DISTINCT pt.agreement_id) AS agg_csv
                 FROM payment_transactions pt
                 JOIN cases c ON c.id = pt.case_id
                 WHERE pt.organization_id = ? AND pt.client_id IN ({$ph}) AND pt.decision = 'PAID' AND pt.payment_type = ? {$dSql}
                 GROUP BY city, bucket
                 ORDER BY amount_paise DESC"
            );
            $stmt->execute($p);
            $rows = self::convertMoneyCols($stmt->fetchAll(), ['amount_paise' => 'amount_paise'], ['tx_count']);
        } elseif ($reportKey === 'unpaid_city_bucket') {
            $p = array_merge([$orgId], $scopeClients);
            $dSql = self::buildDateWhere('c.created_at', $startDate, $endDate, $p);
            $columns = [
                ['key' => 'city', 'label' => 'City', 'type' => 'text'],
                ['key' => 'bucket', 'label' => 'Bucket', 'type' => 'text'],
                ['key' => 'case_count', 'label' => 'Unsettled Cases', 'type' => 'number'],
                ['key' => 'unpaid_cases', 'label' => 'UNPAID Cases', 'type' => 'number'],
                ['key' => 'partially_paid_cases', 'label' => 'PARTIALLY_PAID', 'type' => 'number'],
                ['key' => 'pending_settlement_cases', 'label' => 'Pending Review', 'type' => 'number'],
                ['key' => 'pos_paise', 'label' => 'Unique POS Exposure', 'type' => 'money'],
            ];
            $stmt = $pdo->prepare(
                "SELECT COALESCE(NULLIF(c.city, ''), 'Unspecified') AS city,
                        COALESCE(NULLIF(c.bucket, ''), 'Unspecified') AS bucket,
                        COUNT(*) AS case_count,
                        SUM(CASE WHEN {$uc} THEN 1 ELSE 0 END) AS unpaid_cases,
                        SUM(CASE WHEN {$pp} THEN 1 ELSE 0 END) AS partially_paid_cases,
                        SUM(CASE WHEN {$ps} THEN 1 ELSE 0 END) AS pending_settlement_cases,
                        COALESCE(SUM(c.principal_outstanding), 0) AS pos_paise,
                        GROUP_CONCAT(c.agreement_id) AS agg_csv
                 FROM cases c
                 WHERE c.organization_id = ? AND c.client_id IN ({$ph}) AND (NOT {$fs}) {$dSql}
                 GROUP BY city, bucket
                 ORDER BY pos_paise DESC"
            );
            $stmt->execute($p);
            $rows = self::convertMoneyCols($stmt->fetchAll(), ['pos_paise' => 'pos_paise'], ['case_count', 'unpaid_cases', 'partially_paid_cases', 'pending_settlement_cases']);
        } elseif ($reportKey === 'paid_city_bucket') {
            $p = array_merge([$orgId], $scopeClients);
            $dSql = self::buildDateWhere('c.created_at', $startDate, $endDate, $p);
            $columns = [
                ['key' => 'city', 'label' => 'City', 'type' => 'text'],
                ['key' => 'bucket', 'label' => 'Bucket', 'type' => 'text'],
                ['key' => 'case_count', 'label' => 'Fully Settled Cases', 'type' => 'number'],
                ['key' => 'pos_paise', 'label' => 'Settled POS', 'type' => 'money'],
            ];
            $stmt = $pdo->prepare(
                "SELECT COALESCE(NULLIF(c.city, ''), 'Unspecified') AS city,
                        COALESCE(NULLIF(c.bucket, ''), 'Unspecified') AS bucket,
                        COUNT(*) AS case_count,
                        COALESCE(SUM(c.principal_outstanding), 0) AS pos_paise,
                        GROUP_CONCAT(c.agreement_id) AS agg_csv
                 FROM cases c
                 WHERE c.organization_id = ? AND c.client_id IN ({$ph}) AND {$fs} {$dSql}
                 GROUP BY city, bucket
                 ORDER BY pos_paise DESC"
            );
            $stmt->execute($p);
            $rows = self::convertMoneyCols($stmt->fetchAll(), ['pos_paise' => 'pos_paise'], ['case_count']);
        } elseif ($reportKey === 'rollback_city_bucket') {
            $p = array_merge([$orgId], $scopeClients);
            $dSql = self::buildDateWhere('rc.created_at', $startDate, $endDate, $p);
            $columns = [
                ['key' => 'city', 'label' => 'City', 'type' => 'text'],
                ['key' => 'bucket', 'label' => 'Bucket', 'type' => 'text'],
                ['key' => 'rollback_count', 'label' => 'Rollback Cases', 'type' => 'number'],
                ['key' => 'pos_paise', 'label' => 'Unique Case POS', 'type' => 'money'],
            ];
            $stmt = $pdo->prepare(
                "SELECT COALESCE(NULLIF(c.city, ''), 'Unspecified') AS city,
                        COALESCE(NULLIF(c.bucket, ''), 'Unspecified') AS bucket,
                        COUNT(DISTINCT c.id) AS rollback_count,
                        COALESCE(SUM(c.principal_outstanding), 0) AS pos_paise,
                        GROUP_CONCAT(DISTINCT c.agreement_id) AS agg_csv
                 FROM rollback_cases rc
                 JOIN cases c ON c.id = rc.case_id
                 WHERE rc.organization_id = ? AND rc.client_id IN ({$ph}) {$dSql}
                 GROUP BY city, bucket
                 ORDER BY pos_paise DESC"
            );
            $stmt->execute($p);
            $rows = self::convertMoneyCols($stmt->fetchAll(), ['pos_paise' => 'pos_paise'], ['rollback_count']);
        } elseif ($reportKey === 'released_by_executive') {
            $p1 = array_merge([$orgId], $scopeClients);
            $dSql1 = self::buildDateWhere('rh.released_at', $startDate, $endDate, $p1);
            $p2 = array_merge([$orgId], $scopeClients);
            $dSql2 = self::buildDateWhere('rh.released_at', $startDate, $endDate, $p2);
            $columns = [
                ['key' => 'previous_executive', 'label' => 'Previous Executive', 'type' => 'text'],
                ['key' => 'release_reason', 'label' => 'Release Reason', 'type' => 'text'],
                ['key' => 'release_events', 'label' => 'Release Events', 'type' => 'number'],
                ['key' => 'released_cases', 'label' => 'Unique Cases', 'type' => 'number'],
                ['key' => 'pos_paise', 'label' => 'Unique Released POS', 'type' => 'money'],
            ];
            $stmt = $pdo->prepare(
                "WITH ev AS (
                    SELECT rh.previous_owner_id, rh.release_reason, COUNT(*) AS release_events
                    FROM case_release_history rh
                    WHERE rh.organization_id = ? AND rh.client_id IN ({$ph}) {$dSql1}
                    GROUP BY rh.previous_owner_id, rh.release_reason
                 ),
                 uniq AS (
                    SELECT DISTINCT rh.previous_owner_id, rh.release_reason, rh.case_id
                    FROM case_release_history rh
                    WHERE rh.organization_id = ? AND rh.client_id IN ({$ph}) {$dSql2}
                 )
                 SELECT u.name AS previous_executive, uniq.release_reason,
                        ev.release_events,
                        COUNT(uniq.case_id) AS released_cases,
                        COALESCE(SUM(c.principal_outstanding), 0) AS pos_paise,
                        GROUP_CONCAT(c.agreement_id) AS agg_csv
                 FROM uniq
                 JOIN cases c ON c.id = uniq.case_id
                 JOIN users u ON u.id = uniq.previous_owner_id
                 JOIN ev ON ev.previous_owner_id = uniq.previous_owner_id AND ev.release_reason = uniq.release_reason
                 GROUP BY u.name, uniq.release_reason, ev.release_events
                 ORDER BY released_cases DESC"
            );
            $stmt->execute(array_merge($p1, $p2));
            $rows = self::convertMoneyCols($stmt->fetchAll(), ['pos_paise' => 'pos_paise'], ['release_events', 'released_cases']);
        } elseif ($reportKey === 'ready_to_assign_ageing') {
            $p = array_merge([$orgId], $scopeClients);
            $dSql = self::buildDateWhere('COALESCE(rh.released_at, c.updated_at)', $startDate, $endDate, $p);
            $columns = [
                ['key' => 'agreement_id', 'label' => 'Agreement ID', 'type' => 'text'],
                ['key' => 'customer_name', 'label' => 'Customer', 'type' => 'text'],
                ['key' => 'city', 'label' => 'City', 'type' => 'text'],
                ['key' => 'bucket', 'label' => 'Bucket', 'type' => 'text'],
                ['key' => 'pos_paise', 'label' => 'POS', 'type' => 'money'],
                ['key' => 'previous_executive', 'label' => 'Previous Executive', 'type' => 'text'],
                ['key' => 'release_approved_at', 'label' => 'Released At (IST)', 'type' => 'date'],
                ['key' => 'days_in_pool', 'label' => 'Days in Pool', 'type' => 'number'],
            ];
            $stmt = $pdo->prepare(
                "SELECT c.agreement_id, c.customer_name, COALESCE(c.city, '—') AS city,
                        COALESCE(c.bucket, '—') AS bucket, c.principal_outstanding AS pos_paise,
                        COALESCE(prev_u.name, '—') AS previous_executive,
                        COALESCE(rh.released_at, c.updated_at) AS release_approved_at,
                        c.agreement_id AS agg_csv
                 FROM cases c
                 LEFT JOIN case_release_history rh ON rh.id = (SELECT MAX(id) FROM case_release_history WHERE case_id = c.id)
                 LEFT JOIN users prev_u ON prev_u.id = rh.previous_owner_id
                 WHERE c.organization_id = ? AND c.client_id IN ({$ph}) AND c.case_status = 'Ready to Assign' {$dSql}
                 ORDER BY COALESCE(rh.released_at, c.updated_at) ASC"
            );
            $stmt->execute($p);
            $nowTs = time();
            $rows = array_map(static function (array $r) use ($nowTs): array {
                $relIso = Time::dbToIso((string) $r['release_approved_at']);
                $relTs = $relIso ? strtotime($relIso) : $nowTs;
                $r['days_in_pool'] = max(0, (int) floor(($nowTs - ($relTs ?: $nowTs)) / 86400));
                return $r;
            }, self::convertMoneyCols($stmt->fetchAll(), ['pos_paise' => 'pos_paise'], [], ['release_approved_at']));
        } elseif ($reportKey === 'ownership_duration') {
            $p = array_merge([$orgId], $scopeClients);
            $dSql = self::buildDateWhere('oh.assigned_at', $startDate, $endDate, $p);
            $columns = [
                ['key' => 'agreement_id', 'label' => 'Agreement ID', 'type' => 'text'],
                ['key' => 'executive_name', 'label' => 'Owner', 'type' => 'text'],
                ['key' => 'assignment_type', 'label' => 'Type', 'type' => 'text'],
                ['key' => 'assigned_at', 'label' => 'Assigned At (IST)', 'type' => 'date'],
                ['key' => 'released_at', 'label' => 'Released At (IST)', 'type' => 'date'],
                ['key' => 'duration_days', 'label' => 'Duration (Days)', 'type' => 'number'],
            ];
            $stmt = $pdo->prepare(
                "SELECT c.agreement_id, u.name AS executive_name, oh.assignment_type,
                        oh.assigned_at, oh.released_at, c.agreement_id AS agg_csv
                 FROM case_ownership_history oh
                 JOIN cases c ON c.id = oh.case_id
                 JOIN users u ON u.id = oh.owner_id
                 WHERE oh.organization_id = ? AND oh.client_id IN ({$ph}) {$dSql}
                 ORDER BY oh.assigned_at DESC LIMIT 300"
            );
            $stmt->execute($p);
            $nowTs = time();
            $rows = array_map(static function (array $r) use ($nowTs): array {
                $startTs = strtotime((string) $r['assigned_at'] . ' UTC') ?: $nowTs;
                $endTs = !empty($r['released_at']) ? (strtotime((string) $r['released_at'] . ' UTC') ?: $nowTs) : $nowTs;
                $r['assigned_at'] = Time::dbToIso((string) $r['assigned_at']);
                $r['released_at'] = !empty($r['released_at']) ? Time::dbToIso((string) $r['released_at']) : 'OPEN';
                $r['duration_days'] = max(0.0, round((($endTs - $startTs) / 86400), 1));
                $r['agreementIds'] = [(string) $r['agreement_id']];
                unset($r['agg_csv']);
                return $r;
            }, $stmt->fetchAll());
        } elseif ($reportKey === 'transfer_history') {
            $p = array_merge([$orgId], $scopeClients);
            $dSql = self::buildDateWhere('tr.requested_at', $startDate, $endDate, $p);
            $columns = [
                ['key' => 'batch_ref', 'label' => 'Batch Ref', 'type' => 'text'],
                ['key' => 'requesting_employee', 'label' => 'From Executive', 'type' => 'text'],
                ['key' => 'receiving_employee', 'label' => 'To Executive', 'type' => 'text'],
                ['key' => 'case_count', 'label' => 'Cases', 'type' => 'number'],
                ['key' => 'status', 'label' => 'Status', 'type' => 'text'],
                ['key' => 'requested_at', 'label' => 'Requested At (IST)', 'type' => 'date'],
                ['key' => 'final_ownership_at', 'label' => 'Finalized (IST)', 'type' => 'date'],
            ];
            $stmt = $pdo->prepare(
                "SELECT tr.batch_ref, req_u.name AS requesting_employee, rec_u.name AS receiving_employee,
                        COUNT(tri.case_id) AS case_count, tr.status, tr.requested_at,
                        COALESCE(tr.final_ownership_at, '—') AS final_ownership_at,
                        GROUP_CONCAT(c.agreement_id) AS agg_csv
                 FROM case_transfer_requests tr
                 JOIN users req_u ON req_u.id = tr.requesting_employee_id
                 JOIN users rec_u ON rec_u.id = tr.receiving_employee_id
                 LEFT JOIN case_transfer_request_items tri ON tri.transfer_request_id = tr.id
                 LEFT JOIN cases c ON c.id = tri.case_id
                 WHERE tr.organization_id = ? AND tr.client_id IN ({$ph}) {$dSql}
                 GROUP BY tr.id, tr.batch_ref, req_u.name, rec_u.name, tr.status, tr.requested_at, tr.final_ownership_at
                 ORDER BY tr.id DESC LIMIT 200"
            );
            $stmt->execute($p);
            $rows = self::convertMoneyCols($stmt->fetchAll(), [], ['case_count'], ['requested_at', 'final_ownership_at']);
        } elseif ($reportKey === 'payment_attribution_history') {
            $p = array_merge([$orgId], $scopeClients);
            $dSql = self::buildDateWhere('pt.actual_payment_at', $startDate, $endDate, $p);
            $columns = [
                ['key' => 'source_reference', 'label' => 'Source Ref', 'type' => 'text'],
                ['key' => 'agreement_id', 'label' => 'Agreement ID', 'type' => 'text'],
                ['key' => 'payment_type', 'label' => 'Type', 'type' => 'text'],
                ['key' => 'amount_paise', 'label' => 'Amount', 'type' => 'money'],
                ['key' => 'decision', 'label' => 'Decision', 'type' => 'text'],
                ['key' => 'attributed_owner', 'label' => 'Attributed Owner', 'type' => 'text'],
                ['key' => 'attribution_status', 'label' => 'Attribution Status', 'type' => 'text'],
                ['key' => 'actual_payment_at', 'label' => 'Payment At (IST)', 'type' => 'date'],
            ];
            $stmt = $pdo->prepare(
                "SELECT pt.source_reference, pt.agreement_id, pt.payment_type, pt.amount AS amount_paise,
                        pt.decision, COALESCE(u.name, 'Unattributed') AS attributed_owner,
                        pt.attribution_status, pt.actual_payment_at, pt.agreement_id AS agg_csv
                 FROM payment_transactions pt
                 LEFT JOIN users u ON u.id = pt.attributed_owner_id
                 WHERE pt.organization_id = ? AND pt.client_id IN ({$ph}) {$dSql}
                 ORDER BY pt.actual_payment_at DESC LIMIT 300"
            );
            $stmt->execute($p);
            $rows = self::convertMoneyCols($stmt->fetchAll(), ['amount_paise' => 'amount_paise'], [], ['actual_payment_at']);
        } elseif ($reportKey === 'allocation_performance') {
            $p = array_merge([$orgId], $scopeClients);
            $dSql = self::buildDateWhere('ab.created_at', $startDate, $endDate, $p);
            $columns = [
                ['key' => 'batch_id', 'label' => 'Batch #', 'type' => 'number'],
                ['key' => 'client_name', 'label' => 'Client', 'type' => 'text'],
                ['key' => 'method', 'label' => 'Algorithm', 'type' => 'text'],
                ['key' => 'import_method', 'label' => 'Source', 'type' => 'text'],
                ['key' => 'total_cases', 'label' => 'Cases', 'type' => 'number'],
                ['key' => 'total_pos_paise', 'label' => 'Allocated POS', 'type' => 'money'],
                ['key' => 'operator_name', 'label' => 'Operator', 'type' => 'text'],
                ['key' => 'created_at', 'label' => 'Committed (IST)', 'type' => 'date'],
            ];
            $stmt = $pdo->prepare(
                "SELECT ab.id AS batch_id, cl.name AS client_name, ab.method, ab.import_method,
                        ab.total_cases, ab.total_pos AS total_pos_paise, u.name AS operator_name, ab.created_at,
                        (SELECT GROUP_CONCAT(abi.agreement_id) FROM allocation_batch_items abi WHERE abi.batch_id = ab.id) AS agg_csv
                 FROM allocation_batches ab
                 JOIN clients cl ON cl.id = ab.client_id
                 JOIN users u ON u.id = ab.operator_id
                 WHERE ab.organization_id = ? AND ab.client_id IN ({$ph}) {$dSql}
                 ORDER BY ab.id DESC LIMIT 100"
            );
            $stmt->execute($p);
            $rows = self::convertMoneyCols($stmt->fetchAll(), ['total_pos_paise' => 'total_pos_paise'], ['batch_id', 'total_cases'], ['created_at']);
        } elseif ($reportKey === 'executive_workload_comparison') {
            $payParams = array_merge([$orgId], $scopeClients);
            $payDateSql = self::buildDateWhere('pt.actual_payment_at', $startDate, $endDate, $payParams);
            $columns = [
                ['key' => 'executive_name', 'label' => 'Executive', 'type' => 'text'],
                ['key' => 'active_cases', 'label' => 'Active Cases', 'type' => 'number'],
                ['key' => 'active_pos_paise', 'label' => 'Active POS', 'type' => 'money'],
                ['key' => 'max_active_cases', 'label' => 'Max Cases', 'type' => 'number'],
                ['key' => 'dac_paise', 'label' => 'Attributed DAC', 'type' => 'money'],
                ['key' => 'ecs_paise', 'label' => 'Attributed ECS', 'type' => 'money'],
                ['key' => 'special_paise', 'label' => 'Attributed Special', 'type' => 'money'],
            ];
            $stmt = $pdo->prepare(
                "WITH case_load AS (
                    SELECT c.current_owner_id AS uid, COUNT(*) AS active_cases,
                           COALESCE(SUM(c.principal_outstanding), 0) AS active_pos_paise,
                           GROUP_CONCAT(c.agreement_id) AS agg_csv
                    FROM cases c
                    WHERE c.organization_id = ? AND c.client_id IN ({$ph})
                      AND c.case_status IN ('Active', 'Release Requested') AND c.current_owner_id IS NOT NULL
                    GROUP BY c.current_owner_id
                 ),
                 pay_load AS (
                    SELECT pt.attributed_owner_id AS uid,
                           COALESCE(SUM(CASE WHEN pt.payment_type = 'DAC' THEN pt.amount ELSE 0 END), 0) AS dac_paise,
                           COALESCE(SUM(CASE WHEN pt.payment_type = 'ECS' THEN pt.amount ELSE 0 END), 0) AS ecs_paise,
                           COALESCE(SUM(CASE WHEN pt.payment_type = 'SPECIAL' THEN pt.amount ELSE 0 END), 0) AS special_paise
                    FROM payment_transactions pt
                    WHERE pt.organization_id = ? AND pt.client_id IN ({$ph}) AND pt.decision = 'PAID' {$payDateSql}
                    GROUP BY pt.attributed_owner_id
                 )
                 SELECT u.name AS executive_name,
                        COALESCE(cl.active_cases, 0) AS active_cases,
                        COALESCE(cl.active_pos_paise, 0) AS active_pos_paise,
                        COALESCE(cap.max_active_cases, 250) AS max_active_cases,
                        COALESCE(pl.dac_paise, 0) AS dac_paise,
                        COALESCE(pl.ecs_paise, 0) AS ecs_paise,
                        COALESCE(pl.special_paise, 0) AS special_paise,
                        cl.agg_csv
                 FROM users u
                 LEFT JOIN executive_capacity_settings cap ON cap.user_id = u.id
                 LEFT JOIN case_load cl ON cl.uid = u.id
                 LEFT JOIN pay_load pl ON pl.uid = u.id
                 WHERE u.organization_id = ? AND u.role_code = 'EMPLOYEE' AND u.is_active = 1
                 ORDER BY active_pos_paise DESC"
            );
            $stmt->execute(array_merge([$orgId], $scopeClients, $payParams, [$orgId]));
            $rows = self::convertMoneyCols($stmt->fetchAll(), ['active_pos_paise' => 'active_pos_paise', 'dac_paise' => 'dac_paise', 'ecs_paise' => 'ecs_paise', 'special_paise' => 'special_paise'], ['active_cases', 'max_active_cases']);
        } elseif ($reportKey === 'allocation_gap_analysis') {
            $p = array_merge([$orgId], $scopeClients);
            $dSql = self::buildDateWhere('c.created_at', $startDate, $endDate, $p);
            $columns = [
                ['key' => 'city', 'label' => 'City', 'type' => 'text'],
                ['key' => 'bucket', 'label' => 'Bucket', 'type' => 'text'],
                ['key' => 'total_cases', 'label' => 'Total Cases', 'type' => 'number'],
                ['key' => 'unassigned_cases', 'label' => 'Unassigned Cases', 'type' => 'number'],
                ['key' => 'ready_cases', 'label' => 'Ready to Assign', 'type' => 'number'],
                ['key' => 'gap_pos_paise', 'label' => 'Unallocated POS Gap', 'type' => 'money'],
            ];
            $stmt = $pdo->prepare(
                "SELECT COALESCE(NULLIF(c.city, ''), 'Unspecified') AS city,
                        COALESCE(NULLIF(c.bucket, ''), 'Unspecified') AS bucket,
                        COUNT(*) AS total_cases,
                        SUM(CASE WHEN c.current_owner_id IS NULL THEN 1 ELSE 0 END) AS unassigned_cases,
                        SUM(CASE WHEN c.case_status = 'Ready to Assign' THEN 1 ELSE 0 END) AS ready_cases,
                        COALESCE(SUM(CASE WHEN c.current_owner_id IS NULL AND c.case_status IN ('Unassigned', 'Ready to Assign') THEN c.principal_outstanding ELSE 0 END), 0) AS gap_pos_paise,
                        GROUP_CONCAT(CASE WHEN c.current_owner_id IS NULL THEN c.agreement_id END) AS agg_csv
                 FROM cases c
                 WHERE c.organization_id = ? AND c.client_id IN ({$ph}) {$dSql}
                 GROUP BY city, bucket
                 HAVING gap_pos_paise > 0 OR unassigned_cases > 0
                 ORDER BY gap_pos_paise DESC"
            );
            $stmt->execute($p);
            $rows = self::convertMoneyCols($stmt->fetchAll(), ['gap_pos_paise' => 'gap_pos_paise'], ['total_cases', 'unassigned_cases', 'ready_cases']);
        }

        return ['report' => $def, 'columns' => $columns, 'rows' => $rows];
    }

    public static function getReport(PDO $pdo, array $user, string $reportKey): never
    {
        Security::requireManagement($user);
        $scopeRes = self::resolveClientScope($pdo, $user);
        if ($scopeRes['error'] !== null) {
            Response::error($scopeRes['error'], 403);
        }
        $scopeClients = $scopeRes['scopeClients'];
        $startDate = trim((string) ($_GET['startDate'] ?? ''));
        $endDate = trim((string) ($_GET['endDate'] ?? ''));

        if (count($scopeClients) === 0) {
            foreach (self::REPORT_CATALOG as $r) {
                if ($r['key'] === $reportKey) {
                    Response::json(['report' => $r, 'columns' => [], 'rows' => []]);
                }
            }
            Response::error('Unknown report key.', 404);
        }

        $res = self::executeReport($pdo, $reportKey, (int) $user['organization_id'], $scopeClients, $startDate, $endDate);
        if ($res === null) {
            Response::error('Unknown report key.', 404);
        }
        Response::json($res);
    }

    public static function exportReportCsv(PDO $pdo, array $user, string $reportKey, ?string $ipAddress, ?string $requestRef): never
    {
        Security::requireManagement($user);
        $scopeRes = self::resolveClientScope($pdo, $user);
        if ($scopeRes['error'] !== null) {
            Response::error($scopeRes['error'], 403);
        }
        $scopeClients = $scopeRes['scopeClients'];
        $startDate = trim((string) ($_GET['startDate'] ?? ''));
        $endDate = trim((string) ($_GET['endDate'] ?? ''));

        $res = count($scopeClients) > 0
            ? self::executeReport($pdo, $reportKey, (int) $user['organization_id'], $scopeClients, $startDate, $endDate)
            : null;
        if ($res === null) {
            Response::error('Report not found or empty scope.', 404);
        }

        $header = implode(',', array_map(static fn($c) => Security::sanitizeCsvCell($c['label']), $res['columns']));
        $lines = [$header];
        foreach ($res['rows'] as $row) {
            $cells = [];
            foreach ($res['columns'] as $c) {
                $val = $row[$c['key']] ?? '';
                if ($c['type'] === 'money') {
                    $cells[] = Security::sanitizeCsvCell(Money::paiseToDecimalString((int) $val));
                } else {
                    $cells[] = Security::sanitizeCsvCell($val);
                }
            }
            $lines[] = implode(',', $cells);
        }

        $nowDb = Time::nowUtcDb();
        $pdo->prepare(
            'INSERT INTO export_logs (organization_id, client_id, user_id, export_type, filters_json, row_count, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?)'
        )->execute([
            (int) $user['organization_id'],
            !empty($_GET['clientId']) ? (int) $_GET['clientId'] : null,
            (int) $user['id'],
            'REPORT_' . strtoupper($reportKey),
            json_encode($_GET),
            count($res['rows']),
            $nowDb,
        ]);

        Audit::record(
            $pdo,
            (int) $user['organization_id'],
            null,
            (int) $user['id'],
            (string) $user['role_code'],
            'COLLECTION_REPORT_EXPORTED',
            'report',
            $reportKey,
            null,
            ['rowCount' => count($res['rows'])],
            $ipAddress,
            $requestRef
        );

        Response::csv("mahavtaar_{$reportKey}.csv", $lines);
    }
}
