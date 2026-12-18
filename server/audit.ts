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
  db.prepare(
    `INSERT INTO audit_logs (
      organization_id, client_id, user_id, user_role, action,
      entity_type, entity_id, before_json, after_json, ip_address, request_ref, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    params.organizationId,
    params.clientId ?? null,
    params.userId ?? null,
    params.userRole ?? null,
    params.action,
    params.entityType,
    params.entityId !== undefined && params.entityId !== null ? String(params.entityId) : null,
    params.before !== undefined ? JSON.stringify(params.before) : null,
    params.after !== undefined ? JSON.stringify(params.after) : null,
    params.ipAddress ?? null,
    params.requestRef ?? null,
    nowUtcIso()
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
