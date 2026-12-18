import { Router } from 'express';
import { db, nowUtcIso, withTransaction } from '../db.ts';
import {
  checkLoginRateLimit,
  checkRateLimit,
  createSession,
  getAuthorizedClientIds,
  hashPassword,
  requireAuth,
  requireRole,
  revokeAllUserSessions,
  revokeSession,
  verifyPassword,
} from '../security.ts';
import type { AuthedRequest } from '../security.ts';
import { auditFromReq, recordAudit } from '../audit.ts';
import { loadDemoPortfolio } from '../demoSeed.ts';

export const authRouter = Router();

const DEFAULT_RELEASE_REASONS = [
  'Customer not contactable',
  'Wrong contact details',
  'Customer shifted',
  'Customer dispute',
  'Dealer issue',
  'Fraud concern',
  'Customer unavailable',
  'Repeated unsuccessful attempts',
  'Other',
];

authRouter.get('/status', (_req, res) => {
  const userCount = (db.prepare('SELECT COUNT(*) AS cnt FROM users').get() as { cnt: number }).cnt;
  const org = db.prepare('SELECT id, name, is_demo FROM organizations LIMIT 1').get() as
    | { id: number; name: string; is_demo: number }
    | undefined;

  res.json({
    needsFirstAdminSetup: userCount === 0,
    organizationName: org?.name ?? null,
    isDemo: Boolean(org?.is_demo),
  });
});

authRouter.post('/bootstrap-admin', (req: AuthedRequest, res) => {
  const clientIp = req.ip || 'unknown';
  if (!checkRateLimit('bootstrap_admin', clientIp, 10, 60_000)) {
    res.status(429).json({ error: 'Too many setup attempts. Please wait one minute.' });
    return;
  }

  const { organizationName, organizationCode, name, email, password, mobileNumber, city } = req.body ?? {};
  const cleanOrg = String(organizationName || 'Mahavtaar Enterprises').trim();
  const cleanCode = String(organizationCode || 'MAHAVTAAR')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9_]/g, '_');
  const cleanName = String(name || '').trim();
  const cleanEmail = String(email || '').trim().toLowerCase();
  const cleanPassword = String(password || '');

  if (!cleanName || !cleanEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
    res.status(400).json({ error: 'Valid admin name and email address are required.' });
    return;
  }
  if (cleanPassword.length < 8) {
    res.status(400).json({ error: 'Password must be at least 8 characters long.' });
    return;
  }

  try {
    const result = withTransaction(() => {
      const existingCount = (db.prepare('SELECT COUNT(*) AS cnt FROM users').get() as { cnt: number }).cnt;
      if (existingCount > 0) {
        return null;
      }

      const now = nowUtcIso();
      const orgRes = db
        .prepare(
          `INSERT INTO organizations (name, code, is_demo, created_at, updated_at)
           VALUES (?, ?, 0, ?, ?)`
        )
        .run(cleanOrg, cleanCode || 'MAHAVTAAR', now, now);
      const organizationId = Number(orgRes.lastInsertRowid);

      const passwordHash = hashPassword(cleanPassword);
      const userRes = db
        .prepare(
          `INSERT INTO users (
            organization_id, name, email, password_hash, role_code,
            mobile_number, city, is_active, created_at, updated_at
          ) VALUES (?, ?, ?, ?, 'MANAGEMENT', ?, ?, 1, ?, ?)`
        )
        .run(
          organizationId,
          cleanName,
          cleanEmail,
          passwordHash,
          mobileNumber ? String(mobileNumber).trim() : null,
          city ? String(city).trim() : null,
          now,
          now
        );
      const userId = Number(userRes.lastInsertRowid);

      db.prepare(
        `INSERT INTO system_settings (organization_id, setting_key, setting_value_json, updated_by, updated_at)
         VALUES (?, 'release_reasons', ?, ?, ?)`
      ).run(organizationId, JSON.stringify(DEFAULT_RELEASE_REASONS), userId, now);

      recordAudit({
        organizationId,
        userId,
        userRole: 'MANAGEMENT',
        action: 'FIRST_ADMIN_BOOTSTRAP',
        entityType: 'user',
        entityId: userId,
        after: { email: cleanEmail, organizationName: cleanOrg },
        ipAddress: req.ip ?? null,
        requestRef: req.requestRef ?? null,
      });

      const session = createSession(userId, req.ip ?? null, req.get('user-agent') ?? null);
      return {
        token: session.token,
        expiresAt: session.expiresAt,
        user: {
          id: userId,
          organization_id: organizationId,
          organization_name: cleanOrg,
          is_demo: false,
          name: cleanName,
          email: cleanEmail,
          role_code: 'MANAGEMENT' as const,
          mobile_number: mobileNumber ? String(mobileNumber).trim() : null,
          city: city ? String(city).trim() : null,
        },
      };
    });

    if (!result) {
      res.status(409).json({ error: 'Initial administrator is already configured. Please sign in.' });
      return;
    }

    res.status(201).json({ ...result, clients: [] });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to initialize admin.' });
  }
});

authRouter.post('/login', (req: AuthedRequest, res) => {
  const clientIp = req.ip || 'unknown';
  const email = String(req.body?.email || '').trim().toLowerCase();
  const password = String(req.body?.password || '');

  if (!checkLoginRateLimit(clientIp, email)) {
    res.status(429).json({ error: 'Too many login attempts. Please wait one minute.' });
    return;
  }

  if (!email || !password) {
    res.status(400).json({ error: 'Email and password are required.' });
    return;
  }

  const row = db
    .prepare(
      `SELECT u.id, u.organization_id, u.name, u.email, u.password_hash, u.role_code,
              u.mobile_number, u.city, u.is_active, o.name AS organization_name, o.is_demo
       FROM users u
       JOIN organizations o ON o.id = u.organization_id
       WHERE u.email = ?`
    )
    .get(email) as
    | {
        id: number;
        organization_id: number;
        name: string;
        email: string;
        password_hash: string;
        role_code: 'MANAGEMENT' | 'EMPLOYEE';
        mobile_number: string | null;
        city: string | null;
        is_active: number;
        organization_name: string;
        is_demo: number;
      }
    | undefined;

  if (!row || !verifyPassword(password, row.password_hash)) {
    res.status(401).json({ error: 'Invalid email or password.' });
    return;
  }

  if (!row.is_active) {
    res.status(403).json({ error: 'Your account has been deactivated by Management.' });
    return;
  }

  const session = createSession(row.id, req.ip ?? null, req.get('user-agent') ?? null);
  const user = {
    id: row.id,
    organization_id: row.organization_id,
    organization_name: row.organization_name,
    is_demo: Boolean(row.is_demo),
    name: row.name,
    email: row.email,
    role_code: row.role_code,
    mobile_number: row.mobile_number,
    city: row.city,
  };

  const clientIds = getAuthorizedClientIds(user);
  const clients =
    clientIds.length > 0
      ? db
          .prepare(
            `SELECT id, name, code, contact_email, is_active FROM clients
             WHERE id IN (${clientIds.map(() => '?').join(',')}) ORDER BY name ASC`
          )
          .all(...clientIds)
      : [];

  recordAudit({
    organizationId: row.organization_id,
    userId: row.id,
    userRole: row.role_code,
    action: 'USER_LOGIN',
    entityType: 'user',
    entityId: row.id,
    ipAddress: req.ip ?? null,
    requestRef: req.requestRef ?? null,
  });

  res.json({ token: session.token, expiresAt: session.expiresAt, user, clients });
});

authRouter.post('/logout', requireAuth, (req: AuthedRequest, res) => {
  const token = req.headers.authorization?.slice(7).trim();
  if (token) {
    revokeSession(token);
  }
  auditFromReq(req, {
    action: 'USER_LOGOUT',
    entityType: 'user',
    entityId: req.user!.id,
  });
  res.json({ ok: true });
});

authRouter.get('/me', requireAuth, (req: AuthedRequest, res) => {
  const user = req.user!;
  const clientIds = getAuthorizedClientIds(user);
  const clients =
    clientIds.length > 0
      ? db
          .prepare(
            `SELECT id, name, code, contact_email, is_active FROM clients
             WHERE id IN (${clientIds.map(() => '?').join(',')}) ORDER BY name ASC`
          )
          .all(...clientIds)
      : [];

  res.json({ user, clients });
});

authRouter.post('/change-password', requireAuth, (req: AuthedRequest, res) => {
  const userId = req.user!.id;
  if (!checkRateLimit('change_password', String(userId), 10, 60_000)) {
    res.status(429).json({ error: 'Too many password update attempts. Please wait one minute.' });
    return;
  }

  const currentPassword = String(req.body?.currentPassword || '');
  const newPassword = String(req.body?.newPassword || '');
  if (!currentPassword || newPassword.length < 8) {
    res.status(400).json({ error: 'Current password and a new password (min 8 chars) are required.' });
    return;
  }
  if (currentPassword === newPassword) {
    res.status(400).json({ error: 'New password must be different from your current password.' });
    return;
  }

  const userRow = db
    .prepare('SELECT id, password_hash FROM users WHERE id = ? AND organization_id = ?')
    .get(userId, req.user!.organization_id) as { id: number; password_hash: string } | undefined;

  if (!userRow || !verifyPassword(currentPassword, userRow.password_hash)) {
    res.status(401).json({ error: 'Current password is incorrect.' });
    return;
  }

  const currentToken = req.headers.authorization?.slice(7).trim();
  const now = nowUtcIso();
  withTransaction(() => {
    db.prepare('UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?').run(
      hashPassword(newPassword),
      now,
      userId
    );
    revokeAllUserSessions(userId, currentToken);
    auditFromReq(req, {
      action: 'PASSWORD_CHANGED',
      entityType: 'user',
      entityId: userId,
    });
  });

  res.json({ ok: true });
});

authRouter.post('/load-demo', requireAuth, requireRole('MANAGEMENT'), (req: AuthedRequest, res) => {
  const demoPassword = String(req.body?.demoEmployeePassword || 'Demo@1234');
  if (demoPassword.length < 8) {
    res.status(400).json({ error: 'Demo executive password must be at least 8 characters.' });
    return;
  }

  const summary = loadDemoPortfolio(req.user!.organization_id, req.user!.id, demoPassword);
  res.json({ ok: true, ...summary, demoEmployeePassword: demoPassword });
});

authRouter.post('/clear-demo', requireAuth, requireRole('MANAGEMENT'), (req: AuthedRequest, res) => {
  const orgId = req.user!.organization_id;
  withTransaction(() => {
    db.prepare(
      'DELETE FROM rollback_history WHERE rollback_case_id IN (SELECT id FROM rollback_cases WHERE organization_id = ?)'
    ).run(orgId);
    db.prepare(
      'DELETE FROM rollback_assignments WHERE rollback_case_id IN (SELECT id FROM rollback_cases WHERE organization_id = ?)'
    ).run(orgId);
    db.prepare('DELETE FROM rollback_cases WHERE organization_id = ?').run(orgId);
    db.prepare('DELETE FROM case_settlements WHERE organization_id = ?').run(orgId);
    db.prepare(
      'DELETE FROM payment_decisions WHERE payment_transaction_id IN (SELECT id FROM payment_transactions WHERE organization_id = ?)'
    ).run(orgId);
    db.prepare(
      'DELETE FROM payment_reversals WHERE payment_transaction_id IN (SELECT id FROM payment_transactions WHERE organization_id = ?)'
    ).run(orgId);
    db.prepare(
      'DELETE FROM payment_attributions WHERE payment_transaction_id IN (SELECT id FROM payment_transactions WHERE organization_id = ?)'
    ).run(orgId);
    db.prepare('DELETE FROM payment_transactions WHERE organization_id = ?').run(orgId);
    db.prepare(
      'DELETE FROM payment_import_errors WHERE upload_batch_id IN (SELECT id FROM payment_upload_batches WHERE organization_id = ?)'
    ).run(orgId);
    db.prepare('DELETE FROM payment_upload_batches WHERE organization_id = ?').run(orgId);
    db.prepare('DELETE FROM case_transfer_requests WHERE organization_id = ?').run(orgId);
    db.prepare('DELETE FROM case_release_history WHERE organization_id = ?').run(orgId);
    db.prepare('DELETE FROM case_release_requests WHERE organization_id = ?').run(orgId);
    db.prepare('DELETE FROM allocation_preview_results WHERE organization_id = ?').run(orgId);
    db.prepare('DELETE FROM allocation_batches WHERE organization_id = ?').run(orgId);
    db.prepare('DELETE FROM allocation_strategies WHERE organization_id = ?').run(orgId);
    db.prepare('DELETE FROM import_batches WHERE organization_id = ?').run(orgId);
    db.prepare('DELETE FROM cases WHERE organization_id = ?').run(orgId);
    db.prepare('UPDATE organizations SET is_demo = 0, updated_at = ? WHERE id = ?').run(nowUtcIso(), orgId);
    auditFromReq(req, {
      action: 'DEMO_PORTFOLIO_CLEARED',
      entityType: 'organization',
      entityId: orgId,
    });
  });
  res.json({ ok: true });
});
