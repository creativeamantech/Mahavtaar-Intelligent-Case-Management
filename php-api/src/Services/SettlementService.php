<?php

declare(strict_types=1);

namespace App\Services;

use App\Core\Audit;
use App\Core\Money;
use PDO;
use RuntimeException;

/**
 * Enforces Section 5 separation between payment decisions and case-level settlement status.
 * Partial payments never auto-settle a case; FULLY_SETTLED cases flag discrepancies instead of auto-downgrading.
 */
final class SettlementService
{
    public static function syncOnPaymentChange(
        PDO $pdo,
        int $caseId,
        int $orgId,
        int $actorId,
        int $paymentTxId,
        string $triggerReason,
        string $nowDb
    ): void {
        $stmt = $pdo->prepare(
            'SELECT id, client_id, case_status, settlement_status, principal_outstanding
             FROM cases WHERE id = ? AND organization_id = ? FOR UPDATE'
        );
        $stmt->execute([$caseId, $orgId]);
        $caseRow = $stmt->fetch();
        if (!$caseRow) {
            return;
        }

        $sumStmt = $pdo->prepare(
            "SELECT COALESCE(SUM(amount), 0) AS total_paid
             FROM payment_transactions WHERE case_id = ? AND decision = 'PAID'"
        );
        $sumStmt->execute([$caseId]);
        $paidPaise = Money::decimalToPaise($sumStmt->fetchColumn());
        $posPaise = Money::decimalToPaise($caseRow['principal_outstanding']);
        $curSettlement = (string) $caseRow['settlement_status'];

        if ($curSettlement === 'FULLY_SETTLED') {
            if ($paidPaise < $posPaise) {
                $pdo->prepare('UPDATE cases SET settlement_discrepancy_flag = 1, updated_at = ? WHERE id = ?')
                    ->execute([$nowDb, $caseId]);
                $pdo->prepare(
                    "INSERT INTO case_settlement_events (
                        organization_id, client_id, case_id, old_settlement_status, new_settlement_status,
                        old_case_status, new_case_status, actor_id, reason, payment_transaction_id, created_at
                    ) VALUES (?, ?, ?, 'FULLY_SETTLED', 'FULLY_SETTLED', ?, ?, ?, ?, ?, ?)"
                )->execute([
                    $orgId,
                    (int) $caseRow['client_id'],
                    $caseId,
                    (string) $caseRow['case_status'],
                    (string) $caseRow['case_status'],
                    $actorId,
                    $triggerReason . ' — settlement discrepancy flagged; explicit Management downgrade confirmation required',
                    $paymentTxId,
                    $nowDb,
                ]);
            }
            return;
        }

        $nextSettlement = $paidPaise <= 0
            ? 'UNPAID'
            : ($paidPaise >= $posPaise ? 'PENDING_SETTLEMENT_REVIEW' : 'PARTIALLY_PAID');

        if ($nextSettlement !== $curSettlement) {
            $pdo->prepare('UPDATE cases SET settlement_status = ?, updated_at = ? WHERE id = ?')
                ->execute([$nextSettlement, $nowDb, $caseId]);

            $pdo->prepare(
                'INSERT INTO case_settlement_events (
                    organization_id, client_id, case_id, old_settlement_status, new_settlement_status,
                    old_case_status, new_case_status, actor_id, reason, payment_transaction_id, created_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
            )->execute([
                $orgId,
                (int) $caseRow['client_id'],
                $caseId,
                $curSettlement,
                $nextSettlement,
                (string) $caseRow['case_status'],
                (string) $caseRow['case_status'],
                $actorId,
                $triggerReason,
                $paymentTxId,
                $nowDb,
            ]);
        }
    }

    public static function confirmFullSettlement(
        PDO $pdo,
        int $orgId,
        int $caseId,
        array $actor,
        string $remarks,
        string $nowDb,
        ?string $ipAddress,
        ?string $requestRef
    ): void {
        $stmt = $pdo->prepare('SELECT * FROM cases WHERE id = ? AND organization_id = ? FOR UPDATE');
        $stmt->execute([$caseId, $orgId]);
        $c = $stmt->fetch();
        if (!$c) {
            throw new RuntimeException('Case not found.');
        }
        if ($c['case_status'] === 'Closed Settled' || $c['settlement_status'] === 'FULLY_SETTLED') {
            throw new RuntimeException('Case is already marked as FULLY_SETTLED / Closed Settled.');
        }

        $pdo->prepare(
            "UPDATE case_ownership_history SET released_at = ?, release_reference = 'FULL_SETTLEMENT'
             WHERE case_id = ? AND released_at IS NULL"
        )->execute([$nowDb, $caseId]);

        $pdo->prepare(
            "UPDATE cases
             SET case_status = 'Closed Settled', settlement_status = 'FULLY_SETTLED', is_locked = 1,
                 settlement_discrepancy_flag = 0, version = version + 1, updated_at = ?
             WHERE id = ?"
        )->execute([$nowDb, $caseId]);

        $pdo->prepare(
            'INSERT INTO case_settlements (organization_id, client_id, case_id, confirmed_by, confirmed_at, remarks)
             VALUES (?, ?, ?, ?, ?, ?)
             ON DUPLICATE KEY UPDATE
               confirmed_by = VALUES(confirmed_by),
               confirmed_at = VALUES(confirmed_at),
               remarks = VALUES(remarks)'
        )->execute([$orgId, (int) $c['client_id'], $caseId, (int) $actor['id'], $nowDb, $remarks !== '' ? $remarks : null]);

        $pdo->prepare(
            "INSERT INTO case_status_history (organization_id, client_id, case_id, old_status, new_status, changed_by, reason, created_at)
             VALUES (?, ?, ?, ?, 'Closed Settled', ?, ?, ?)"
        )->execute([
            $orgId,
            (int) $c['client_id'],
            $caseId,
            (string) $c['case_status'],
            (int) $actor['id'],
            'Full settlement confirmed: ' . ($remarks !== '' ? $remarks : 'Verified Paid'),
            $nowDb,
        ]);

        $pdo->prepare(
            "INSERT INTO case_settlement_events (
                organization_id, client_id, case_id, old_settlement_status, new_settlement_status,
                old_case_status, new_case_status, actor_id, reason, payment_transaction_id, created_at
            ) VALUES (?, ?, ?, ?, 'FULLY_SETTLED', ?, 'Closed Settled', ?, ?, NULL, ?)"
        )->execute([
            $orgId,
            (int) $c['client_id'],
            $caseId,
            (string) $c['settlement_status'],
            (string) $c['case_status'],
            (int) $actor['id'],
            $remarks !== '' ? $remarks : 'Full settlement confirmed by Management',
            $nowDb,
        ]);

        Audit::record(
            $pdo,
            $orgId,
            (int) $c['client_id'],
            (int) $actor['id'],
            (string) $actor['role_code'],
            'CASE_SETTLEMENT_CONFIRMED',
            'case',
            $caseId,
            null,
            ['agreementId' => $c['agreement_id'], 'remarks' => $remarks],
            $ipAddress,
            $requestRef
        );
    }

    public static function downgradeSettlement(
        PDO $pdo,
        int $orgId,
        int $caseId,
        array $actor,
        string $targetSettlementStatus,
        ?string $requestedCaseStatus,
        string $reason,
        string $nowDb,
        ?string $ipAddress,
        ?string $requestRef
    ): array {
        $stmt = $pdo->prepare('SELECT * FROM cases WHERE id = ? AND organization_id = ? FOR UPDATE');
        $stmt->execute([$caseId, $orgId]);
        $c = $stmt->fetch();
        if (!$c) {
            throw new RuntimeException('Case not found.');
        }

        if (
            $c['settlement_status'] !== 'FULLY_SETTLED' &&
            (int) $c['settlement_discrepancy_flag'] !== 1 &&
            $c['case_status'] !== 'Closed Settled'
        ) {
            throw new RuntimeException('Case is not currently settled or flagged for settlement downgrade.');
        }

        $allowedCaseTargets = [
            'Unassigned',
            'Ready to Assign',
            'Active',
            'Restricted / Under Review',
            'Rollback Assigned',
            'Rollback Closed',
        ];
        $nextCaseStatus = (string) $c['case_status'];
        if ($requestedCaseStatus !== null && $requestedCaseStatus !== '') {
            if (!in_array($requestedCaseStatus, $allowedCaseTargets, true)) {
                throw new RuntimeException("Invalid target case status \"{$requestedCaseStatus}\".");
            }
            $nextCaseStatus = $requestedCaseStatus;
        } elseif ($c['case_status'] === 'Closed Settled') {
            $nextCaseStatus = $c['current_owner_id'] !== null ? 'Active' : 'Ready to Assign';
        }

        if ($nextCaseStatus === 'Active' && $c['current_owner_id'] === null) {
            throw new RuntimeException('Cannot set downgraded case to Active without an assigned owner; select Ready to Assign or Unassigned.');
        }

        $nextLocked = ($nextCaseStatus === 'Restricted / Under Review' || str_starts_with($nextCaseStatus, 'Rollback')) ? 1 : 0;

        $pdo->prepare(
            'UPDATE cases
             SET settlement_status = ?, case_status = ?, is_locked = ?, settlement_discrepancy_flag = 0,
                 version = version + 1, updated_at = ?
             WHERE id = ?'
        )->execute([$targetSettlementStatus, $nextCaseStatus, $nextLocked, $nowDb, $caseId]);

        $pdo->prepare('DELETE FROM case_settlements WHERE case_id = ?')->execute([$caseId]);

        if ($nextCaseStatus !== $c['case_status']) {
            $pdo->prepare(
                'INSERT INTO case_status_history (organization_id, client_id, case_id, old_status, new_status, changed_by, reason, created_at)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
            )->execute([
                $orgId,
                (int) $c['client_id'],
                $caseId,
                (string) $c['case_status'],
                $nextCaseStatus,
                (int) $actor['id'],
                "Settlement downgraded to {$targetSettlementStatus}: {$reason}",
                $nowDb,
            ]);
        }

        $pdo->prepare(
            'INSERT INTO case_settlement_events (
                organization_id, client_id, case_id, old_settlement_status, new_settlement_status,
                old_case_status, new_case_status, actor_id, reason, payment_transaction_id, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?)'
        )->execute([
            $orgId,
            (int) $c['client_id'],
            $caseId,
            (string) $c['settlement_status'],
            $targetSettlementStatus,
            (string) $c['case_status'],
            $nextCaseStatus,
            (int) $actor['id'],
            $reason,
            $nowDb,
        ]);

        Audit::record(
            $pdo,
            $orgId,
            (int) $c['client_id'],
            (int) $actor['id'],
            (string) $actor['role_code'],
            'CASE_SETTLEMENT_DOWNGRADED',
            'case',
            $caseId,
            ['settlement_status' => $c['settlement_status'], 'case_status' => $c['case_status']],
            ['settlement_status' => $targetSettlementStatus, 'case_status' => $nextCaseStatus, 'reason' => $reason],
            $ipAddress,
            $requestRef
        );

        return ['settlementStatus' => $targetSettlementStatus, 'caseStatus' => $nextCaseStatus];
    }
}
