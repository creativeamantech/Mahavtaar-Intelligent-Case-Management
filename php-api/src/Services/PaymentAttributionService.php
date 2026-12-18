<?php

declare(strict_types=1);

namespace App\Services;

use PDO;

/**
 * Resolves payment ownership strictly using half-open intervals [assigned_at, released_at).
 * At an exact transfer timestamp (assigned_at = T), the new owner receives attribution.
 * Never guesses when no interval contains actual_payment_at -> UNATTRIBUTED_EXCEPTION.
 */
final class PaymentAttributionService
{
    public static function resolveAtTimestamp(PDO $pdo, int $caseId, string $actualPaymentUtcDb): array
    {
        $stmt = $pdo->prepare(
            'SELECT id, owner_id
             FROM case_ownership_history
             WHERE case_id = ?
               AND assigned_at <= ?
               AND (released_at IS NULL OR ? < released_at)
             ORDER BY assigned_at ASC'
        );
        $stmt->execute([$caseId, $actualPaymentUtcDb, $actualPaymentUtcDb]);
        $matches = $stmt->fetchAll();

        if (count($matches) === 1) {
            return [
                'attributionStatus' => 'ATTRIBUTED',
                'attributedOwnerId' => (int) $matches[0]['owner_id'],
                'ownershipHistoryId' => (int) $matches[0]['id'],
            ];
        }
        if (count($matches) > 1) {
            return [
                'attributionStatus' => 'AMBIGUOUS',
                'attributedOwnerId' => null,
                'ownershipHistoryId' => null,
            ];
        }
        return [
            'attributionStatus' => 'UNATTRIBUTED_EXCEPTION',
            'attributedOwnerId' => null,
            'ownershipHistoryId' => null,
        ];
    }
}
