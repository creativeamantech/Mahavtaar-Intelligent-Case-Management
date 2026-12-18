<?php

declare(strict_types=1);

namespace Tests;

use App\Core\Money;
use App\Core\Time;
use App\Services\AllocationEngine;
use App\Services\PaymentAttributionService;
use App\Services\SettlementService;
use PDO;
use PHPUnit\Framework\TestCase;

final class MoneyAndParityTest extends TestCase
{
    public function testMoneyRejectsMoreThanTwoDecimalsWithoutTruncation(): void
    {
        $this->assertSame(1250050, Money::parseToPaise('12500.50'));
        $this->assertSame(840000, Money::parseToPaise('₹ 8,400'));
        $this->assertNull(Money::parseToPaise('100.123'));
        $this->assertNull(Money::parseToPaise('1e5'));
        $this->assertNull(Money::parseToPaise('-50.00'));
        $this->assertSame('12500.50', Money::paiseToDecimalString(1250050));
        $this->assertSame(1250050, Money::decimalToPaise('12500.50'));
    }

    public function testIstPaymentTimestampParsesToExactUtcDbString(): void
    {
        $utc = Time::parsePaymentTimestampToDb('2026-12-10', '14:30:00');
        $this->assertSame('2026-12-10 09:00:00.000', $utc);
    }

    public function testHalfOpenOwnershipIntervalAndSettlementSeparation(): void
    {
        $pdo = new PDO('sqlite::memory:');
        $pdo->setAttribute(PDO::ATTR_ERRMODE, PDO::ERRMODE_EXCEPTION);
        $pdo->setAttribute(PDO::ATTR_DEFAULT_FETCH_MODE, PDO::FETCH_ASSOC);

        $pdo->exec("
            CREATE TABLE cases (
                id INTEGER PRIMARY KEY, organization_id INTEGER, client_id INTEGER,
                agreement_id TEXT, case_status TEXT, settlement_status TEXT,
                principal_outstanding TEXT, current_owner_id INTEGER, is_locked INTEGER,
                settlement_discrepancy_flag INTEGER DEFAULT 0, version INTEGER DEFAULT 1, updated_at TEXT
            );
            CREATE TABLE case_ownership_history (
                id INTEGER PRIMARY KEY, organization_id INTEGER, client_id INTEGER, case_id INTEGER,
                owner_id INTEGER, assigned_at TEXT, released_at TEXT
            );
            CREATE TABLE payment_transactions (
                id INTEGER PRIMARY KEY, case_id INTEGER, amount TEXT, decision TEXT
            );
            CREATE TABLE case_settlement_events (
                id INTEGER PRIMARY KEY AUTOINCREMENT, organization_id INTEGER, client_id INTEGER, case_id INTEGER,
                old_settlement_status TEXT, new_settlement_status TEXT, old_case_status TEXT, new_case_status TEXT,
                actor_id INTEGER, reason TEXT, payment_transaction_id INTEGER, created_at TEXT
            );
        ");

        $pdo->exec("INSERT INTO cases VALUES (1, 1, 1, 'AGR-1', 'Active', 'UNPAID', '10000.00', 20, 0, 0, 1, '2026-12-01 00:00:00.000')");
        $pdo->exec("INSERT INTO case_ownership_history VALUES (1, 1, 1, 1, 10, '2026-12-01 00:00:00.000', '2026-12-10 09:00:00.000')");
        $pdo->exec("INSERT INTO case_ownership_history VALUES (2, 1, 1, 1, 20, '2026-12-10 09:00:00.000', NULL)");

        // Exact boundary belongs to new owner (20)
        $atTransfer = PaymentAttributionService::resolveAtTimestamp($pdo, 1, '2026-12-10 09:00:00.000');
        $this->assertSame('ATTRIBUTED', $atTransfer['attributionStatus']);
        $this->assertSame(20, $atTransfer['attributedOwnerId']);

        // Before transfer belongs to old owner (10)
        $beforeTransfer = PaymentAttributionService::resolveAtTimestamp($pdo, 1, '2026-12-10 08:59:59.000');
        $this->assertSame(10, $beforeTransfer['attributedOwnerId']);

        // Before initial assignment -> UNATTRIBUTED_EXCEPTION
        $beforeStart = PaymentAttributionService::resolveAtTimestamp($pdo, 1, '2026-11-30 23:59:59.000');
        $this->assertSame('UNATTRIBUTED_EXCEPTION', $beforeStart['attributionStatus']);

        // Partial payment moves to PARTIALLY_PAID (never FULLY_SETTLED / Closed Settled)
        $pdo->exec("INSERT INTO payment_transactions VALUES (1, 1, '4000.00', 'PAID')");
        SettlementService::syncOnPaymentChange($pdo, 1, 1, 1, 1, 'Partial verified', '2026-12-10 10:00:00.000');
        $row = $pdo->query('SELECT case_status, settlement_status FROM cases WHERE id = 1')->fetch();
        $this->assertSame('Active', $row['case_status']);
        $this->assertSame('PARTIALLY_PAID', $row['settlement_status']);
    }

    public function testAllocationEngineDeterministicAcrossMethods(): void
    {
        $cases = [
            ['id' => 1, 'agreement_id' => 'AGR1', 'customer_name' => 'A', 'city' => 'Indore', 'bucket' => 'B1', 'principal_outstanding_paise' => 5000000, 'current_owner_id' => null, 'case_status' => 'Unassigned'],
            ['id' => 2, 'agreement_id' => 'AGR2', 'customer_name' => 'B', 'city' => 'Pune', 'bucket' => 'B2', 'principal_outstanding_paise' => 3000000, 'current_owner_id' => null, 'case_status' => 'Unassigned'],
            ['id' => 3, 'agreement_id' => 'AGR3', 'customer_name' => 'C', 'city' => 'Indore', 'bucket' => 'B1', 'principal_outstanding_paise' => 2000000, 'current_owner_id' => null, 'case_status' => 'Unassigned'],
        ];
        $execs = [
            ['id' => 10, 'name' => 'Exec A', 'activeCases' => 0, 'activePosPaise' => 0, 'maxActiveCases' => 100, 'maxActivePosPaise' => 100000000, 'weight' => 1.0, 'eligibleCities' => [], 'eligibleBuckets' => []],
            ['id' => 20, 'name' => 'Exec B', 'activeCases' => 0, 'activePosPaise' => 0, 'maxActiveCases' => 100, 'maxActivePosPaise' => 100000000, 'weight' => 1.0, 'eligibleCities' => [], 'eligibleBuckets' => []],
        ];

        foreach (['POS_BALANCED', 'ROUND_ROBIN', 'BUCKET_WISE', 'CAPACITY_BASED'] as $method) {
            $r1 = AllocationEngine::compute($cases, $execs, $method, ['seed' => 'fixed-seed']);
            $r2 = AllocationEngine::compute($cases, $execs, $method, ['seed' => 'fixed-seed']);
            $this->assertSame($r1['assignments'], $r2['assignments']);
            $this->assertSame(3, $r1['summary']['totalAssignedCases']);
            $this->assertSame(10000000, $r1['summary']['totalAssignedPosPaise']);
        }
    }
}
