import crypto from 'node:crypto';
import { db, nowUtcIso } from './db.ts';
import type { AuthedRequest } from './security.ts';

export interface AuditParams {
  organizationId: number;
  clientId?: number | null;
  userId?: number | null;
  userRole?: string | null;
  action: string;
  entityType: string;
  entityId?: string | number | null;
  before?: unknown;
  after?: unknown;
  ipAddress?: string | null;
  requestRef?: string | null;
}

export function recordAudit(params: AuditParams): void {
  const createdAt = nowUtcIso();
  const entityIdStr =
    params.entityId !== undefined && params.entityId !== null ? String(params.entityId) : null;
  const beforeJson = params.before !== undefined ? JSON.stringify(params.before) : null;
  const afterJson = params.after !== undefined ? JSON.stringify(params.after) : null;

  const lastRow = db
    .prepare('SELECT entry_hash FROM audit_logs WHERE organization_id = ? ORDER BY id DESC LIMIT 1')
    .get(params.organizationId) as { entry_hash: string | null } | undefined;

  const prevHash = lastRow?.entry_hash ?? 'GENESIS';
  const entryHash = crypto
    .createHash('sha256')
    .update(
      JSON.stringify([
        prevHash,
        params.organizationId,
        params.clientId ?? null,
        params.userId ?? null,
        params.userRole ?? null,
        params.action,
        params.entityType,
        entityIdStr,
        beforeJson,
        afterJson,
        params.requestRef ?? null,
        createdAt,
      ])
    )
    .digest('hex');

  db.prepare(
    `INSERT INTO audit_logs (
      organization_id, client_id, user_id, user_role, action,
      entity_type, entity_id, before_json, after_json, ip_address, request_ref,
      prev_hash, entry_hash, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    params.organizationId,
    params.clientId ?? null,
    params.userId ?? null,
    params.userRole ?? null,
    params.action,
    params.entityType,
    entityIdStr,
    beforeJson,
    afterJson,
    params.ipAddress ?? null,
    params.requestRef ?? null,
    prevHash,
    entryHash,
    createdAt
  );
}

export function auditFromReq(
  req: AuthedRequest,
  params: Omit<AuditParams, 'organizationId' | 'userId' | 'userRole' | 'ipAddress' | 'requestRef'>
): void {
  if (!req.user) return;
  recordAudit({
    organizationId: req.user.organization_id,
    userId: req.user.id,
    userRole: req.user.role_code,
    ipAddress: req.ip ?? null,
    requestRef: req.requestRef ?? null,
    ...params,
  });
}
