<?php

declare(strict_types=1);

namespace App\Core;

use PDO;

final class Audit
{
    public const GENESIS_HASH = '0000000000000000000000000000000000000000000000000000000000000000';

    public static function record(
        PDO $pdo,
        int $organizationId,
        ?int $clientId,
        ?int $userId,
        ?string $userRole,
        string $action,
        string $entityType,
        int|string|null $entityId = null,
        mixed $before = null,
        mixed $after = null,
        ?string $ipAddress = null,
        ?string $requestRef = null
    ): void {
        $prevStmt = $pdo->prepare(
            'SELECT entry_hash FROM audit_logs WHERE organization_id = ? ORDER BY id DESC LIMIT 1'
        );
        $prevStmt->execute([$organizationId]);
        $prevRow = $prevStmt->fetch();
        $prevHash = ($prevRow && !empty($prevRow['entry_hash'])) ? (string) $prevRow['entry_hash'] : self::GENESIS_HASH;

        $beforeJson = $before !== null ? json_encode($before, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES) : null;
        $afterJson = $after !== null ? json_encode($after, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES) : null;
        $createdAtDb = Time::nowUtcDb();
        $entityIdStr = $entityId !== null ? (string) $entityId : null;

        $material = implode('|', [
            $prevHash,
            (string) $organizationId,
            $clientId !== null ? (string) $clientId : '',
            $userId !== null ? (string) $userId : '',
            $userRole ?? '',
            $action,
            $entityType,
            $entityIdStr ?? '',
            $beforeJson ?? '',
            $afterJson ?? '',
            $createdAtDb,
        ]);
        $entryHash = hash('sha256', $material);

        $stmt = $pdo->prepare(
            'INSERT INTO audit_logs (
                organization_id, client_id, user_id, user_role, action, entity_type, entity_id,
                before_json, after_json, ip_address, request_ref, prev_hash, entry_hash, created_at
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
        );
        $stmt->execute([
            $organizationId,
            $clientId,
            $userId,
            $userRole,
            $action,
            $entityType,
            $entityIdStr,
            $beforeJson,
            $afterJson,
            $ipAddress,
            $requestRef,
            $prevHash,
            $entryHash,
            $createdAtDb,
        ]);
    }
}
