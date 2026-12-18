import { Router } from 'express';
import { db, nowUtcIso, parseAmountToPaise, withTransaction } from '../db.ts';
import {
  checkRateLimit,
  getAuthorizedClientIds,
  hashPassword,
  requireAuth,
  requireRole,
  revokeAllUserSessions,
  verifyPassword,
} from '../security.ts';
import type { AuthedRequest } from '../security.ts';
import { auditFromReq } from '../audit.ts';

export const clientsAndUsersRouter = Router();

clientsAndUsersRouter.use(requireAuth);

// --- CLIENTS ---

clientsAndUsersRouter.get('/clients', (req: AuthedRequest, res) => {
  const user = req.user!;
  const authorizedIds = getAuthorizedClientIds(user);
  if (authorizedIds.length === 0) {
    res.json({ clients: [] });
    return;
  }

  const placeholders = authorizedIds.map(() => '?').join(',');
  const ownerFilter = user.role_code === 'EMPLOYEE' ? 'AND c2.current_owner_id = ?' : '';
  const params: (string | number)[] = [...authorizedIds];
  if (user.role_code === 'EMPLOYEE') {
    params.push(user.id);
  }

  const rows = db
    .prepare(
      `SELECT cl.id, cl.organization_id, cl.name, cl.code, cl.contact_email, cl.is_active, cl.created_at,
              COUNT(c2.id) AS total_cases,
              COALESCE(SUM(c2.principal_outstanding_paise), 0) AS total_pos_paise
       FROM clients cl
       LEFT JOIN cases c2 ON c2.client_id = cl.id ${ownerFilter}
       WHERE cl.id IN (${placeholders})
       GROUP BY cl.id
       ORDER BY cl.name ASC`
    )
    .all(...params);

  res.json({ clients: rows });
});

clientsAndUsersRouter.post('/clients', requireRole('MANAGEMENT'), (req: AuthedRequest, res) => {
  const name = String(req.body?.name || '').trim();
  const code = String(req.body?.code || '')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9_]/g, '_');
  const contactEmail = req.body?.contact_email ? String(req.body.contact_email).trim() : null;

  if (!name || !code) {
    res.status(400).json({ error: 'Client name and code are required.' });
    return;
  }

  const orgId = req.user!.organization_id;
  const dup = db
    .prepare('SELECT id FROM clients WHERE organization_id = ? AND code = ?')
    .get(orgId, code);
  if (dup) {
    res.status(409).json({ error: `Client code "${code}" already exists in this organization.` });
    return;
  }

  const now = nowUtcIso();
  const created = withTransaction(() => {
    const info = db
      .prepare(
        `INSERT INTO clients (organization_id, name, code, contact_email, is_active, created_at, updated_at)
         VALUES (?, ?, ?, ?, 1, ?, ?)`
      )
      .run(orgId, name, code, contactEmail, now, now);
    const clientId = Number(info.lastInsertRowid);

    db.prepare(
      `INSERT OR IGNORE INTO user_client_permissions (organization_id, user_id, client_id, can_view, can_manage, created_at)
       VALUES (?, ?, ?, 1, 1, ?)`
    ).run(orgId, req.user!.id, clientId, now);

    auditFromReq(req, {
      clientId,
      action: 'CLIENT_CREATED',
      entityType: 'client',
      entityId: clientId,
      after: { name, code, contactEmail },
    });

    return db.prepare('SELECT * FROM clients WHERE id = ?').get(clientId);
  });

  res.status(201).json({ client: created });
});

clientsAndUsersRouter.patch('/clients/:id', requireRole('MANAGEMENT'), (req: AuthedRequest, res) => {
  const clientId = Number(req.params.id);
  const orgId = req.user!.organization_id;
  const existing = db
    .prepare('SELECT * FROM clients WHERE id = ? AND organization_id = ?')
    .get(clientId, orgId) as Record<string, unknown> | undefined;

  if (!existing) {
    res.status(404).json({ error: 'Client not found.' });
    return;
  }

  const name = req.body?.name !== undefined ? String(req.body.name).trim() : String(existing.name);
  const contactEmail =
    req.body?.contact_email !== undefined
      ? req.body.contact_email
        ? String(req.body.contact_email).trim()
        : null
      : (existing.contact_email as string | null);
  const isActive =
    req.body?.is_active !== undefined ? (req.body.is_active ? 1 : 0) : Number(existing.is_active);

  if (!name) {
    res.status(400).json({ error: 'Client name cannot be empty.' });
    return;
  }

  db.prepare(
    'UPDATE clients SET name = ?, contact_email = ?, is_active = ?, updated_at = ? WHERE id = ?'
  ).run(name, contactEmail, isActive, nowUtcIso(), clientId);

  auditFromReq(req, {
    clientId,
    action: 'CLIENT_UPDATED',
    entityType: 'client',
    entityId: clientId,
    before: existing,
    after: { name, contactEmail, isActive },
  });

  const updated = db.prepare('SELECT * FROM clients WHERE id = ?').get(clientId);
  res.json({ client: updated });
});

// --- USERS & EXECUTIVES ---

clientsAndUsersRouter.get('/users/executives', (req: AuthedRequest, res) => {
  const orgId = req.user!.organization_id;
  const clientId = req.query.clientId ? Number(req.query.clientId) : null;

  const rows = db
    .prepare(
      `SELECT u.id, u.name, u.email, u.mobile_number, u.city, u.is_active,
              ecs.max_active_cases, ecs.max_active_pos_paise, ecs.default_weight,
              ecs.eligible_cities_json, ecs.eligible_buckets_json,
              COUNT(DISTINCT CASE WHEN c.case_status IN ('Active', 'Release Requested') ${
                clientId ? 'AND c.client_id = ?' : ''
              } THEN c.id END) AS active_cases,
              COALESCE(SUM(CASE WHEN c.case_status IN ('Active', 'Release Requested') ${
                clientId ? 'AND c.client_id = ?' : ''
              } THEN c.principal_outstanding_paise ELSE 0 END), 0) AS active_pos_paise
       FROM users u
       LEFT JOIN executive_capacity_settings ecs ON ecs.user_id = u.id
       LEFT JOIN cases c ON c.current_owner_id = u.id AND c.organization_id = u.organization_id
       WHERE u.organization_id = ? AND u.role_code = 'EMPLOYEE' AND u.is_active = 1
       ${
         clientId
           ? 'AND EXISTS (SELECT 1 FROM user_client_permissions ucp WHERE ucp.user_id = u.id AND ucp.client_id = ? AND ucp.can_view = 1)'
           : ''
       }
       GROUP BY u.id
       ORDER BY u.name ASC`
    )
    .all(...(clientId ? [clientId, clientId, orgId, clientId] : [orgId])) as Array<
    Record<string, unknown>
  >;

  const isEmployee = req.user!.role_code === 'EMPLOYEE';
  const executives = rows.map((r) =>
    isEmployee
      ? { id: r.id, name: r.name, city: r.city }
      : {
          ...r,
          eligible_cities: r.eligible_cities_json ? JSON.parse(String(r.eligible_cities_json)) : [],
          eligible_buckets: r.eligible_buckets_json ? JSON.parse(String(r.eligible_buckets_json)) : [],
        }
  );

  res.json({ executives });
});

clientsAndUsersRouter.get('/users', requireRole('MANAGEMENT'), (req: AuthedRequest, res) => {
  const orgId = req.user!.organization_id;
  const rows = db
    .prepare(
      `SELECT u.id, u.organization_id, u.name, u.email, u.role_code, u.mobile_number, u.city, u.is_active, u.created_at,
              ecs.max_active_cases, ecs.max_active_pos_paise, ecs.default_weight,
              ecs.eligible_cities_json, ecs.eligible_buckets_json,
              COUNT(DISTINCT CASE WHEN c.case_status IN ('Active', 'Release Requested') THEN c.id END) AS active_cases,
              COALESCE(SUM(CASE WHEN c.case_status IN ('Active', 'Release Requested') THEN c.principal_outstanding_paise ELSE 0 END), 0) AS active_pos_paise
       FROM users u
       LEFT JOIN executive_capacity_settings ecs ON ecs.user_id = u.id
       LEFT JOIN cases c ON c.current_owner_id = u.id AND c.organization_id = u.organization_id
       WHERE u.organization_id = ?
       GROUP BY u.id
       ORDER BY u.role_code DESC, u.name ASC`
    )
    .all(orgId) as Array<Record<string, unknown>>;

  const perms = db
    .prepare('SELECT user_id, client_id FROM user_client_permissions WHERE organization_id = ? AND can_view = 1')
    .all(orgId) as { user_id: number; client_id: number }[];

  const permMap = new Map<number, number[]>();
  for (const p of perms) {
    const arr = permMap.get(p.user_id) ?? [];
    arr.push(p.client_id);
    permMap.set(p.user_id, arr);
  }

  const users = rows.map((r) => ({
    id: r.id,
    organization_id: r.organization_id,
    name: r.name,
    email: r.email,
    role_code: r.role_code,
    mobile_number: r.mobile_number,
    city: r.city,
    is_active: Boolean(r.is_active),
    created_at: r.created_at,
    max_active_cases: r.max_active_cases ?? 250,
    max_active_pos_paise: r.max_active_pos_paise ?? 2500000000,
    default_weight: r.default_weight ?? 1.0,
    eligible_cities: r.eligible_cities_json ? JSON.parse(String(r.eligible_cities_json)) : [],
    eligible_buckets: r.eligible_buckets_json ? JSON.parse(String(r.eligible_buckets_json)) : [],
    active_cases: r.active_cases,
    active_pos_paise: r.active_pos_paise,
    client_ids: permMap.get(Number(r.id)) ?? [],
  }));

  res.json({ users });
});

clientsAndUsersRouter.post('/users', requireRole('MANAGEMENT'), (req: AuthedRequest, res) => {
  const {
    name,
    email,
    password,
    role_code,
    mobile_number,
    city,
    client_ids,
    max_active_cases,
    max_active_pos,
    default_weight,
    eligible_cities,
    eligible_buckets,
  } = req.body ?? {};

  const cleanName = String(name || '').trim();
  const cleanEmail = String(email || '').trim().toLowerCase();
  const cleanPassword = String(password || '');
  const cleanRole = role_code === 'MANAGEMENT' ? 'MANAGEMENT' : 'EMPLOYEE';

  if (!cleanName || !cleanEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
    res.status(400).json({ error: 'Valid name and email address are required.' });
    return;
  }
  if (cleanPassword.length < 8) {
    res.status(400).json({ error: 'Password must be at least 8 characters long.' });
    return;
  }

  const dup = db.prepare('SELECT id FROM users WHERE email = ?').get(cleanEmail);
  if (dup) {
    res.status(409).json({ error: 'A user with this email already exists.' });
    return;
  }

  const orgId = req.user!.organization_id;
  const now = nowUtcIso();
  const maxPosPaise =
    max_active_pos !== undefined ? parseAmountToPaise(max_active_pos) ?? 2500000000 : 2500000000;
  const maxCases = Math.max(1, Number(max_active_cases || 250));
  const weight = Math.max(0.1, Number(default_weight || 1.0));
  const citiesArr = Array.isArray(eligible_cities) ? eligible_cities.map((x) => String(x).trim()).filter(Boolean) : [];
  const bucketsArr = Array.isArray(eligible_buckets) ? eligible_buckets.map((x) => String(x).trim()).filter(Boolean) : [];
  const clientIdsArr: number[] = Array.isArray(client_ids) ? client_ids.map(Number).filter(Boolean) : [];

  const createdId = withTransaction(() => {
    const info = db
      .prepare(
        `INSERT INTO users (
          organization_id, name, email, password_hash, role_code, mobile_number, city, is_active, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`
      )
      .run(
        orgId,
        cleanName,
        cleanEmail,
        hashPassword(cleanPassword),
        cleanRole,
        mobile_number ? String(mobile_number).trim() : null,
        city ? String(city).trim() : null,
        now,
        now
      );
    const userId = Number(info.lastInsertRowid);

    db.prepare(
      `INSERT INTO executive_capacity_settings (
        organization_id, user_id, max_active_cases, max_active_pos_paise, default_weight,
        eligible_cities_json, eligible_buckets_json, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      orgId,
      userId,
      maxCases,
      maxPosPaise,
      weight,
      JSON.stringify(citiesArr),
      JSON.stringify(bucketsArr),
      now
    );

    const insertPerm = db.prepare(
      `INSERT OR IGNORE INTO user_client_permissions (organization_id, user_id, client_id, can_view, can_manage, created_at)
       VALUES (?, ?, ?, 1, ?, ?)`
    );
    for (const cid of clientIdsArr) {
      const validClient = db
        .prepare('SELECT id FROM clients WHERE id = ? AND organization_id = ?')
        .get(cid, orgId);
      if (validClient) {
        insertPerm.run(orgId, userId, cid, cleanRole === 'MANAGEMENT' ? 1 : 0, now);
      }
    }

    auditFromReq(req, {
      action: 'USER_CREATED',
      entityType: 'user',
      entityId: userId,
      after: { name: cleanName, email: cleanEmail, role_code: cleanRole, client_ids: clientIdsArr },
    });

    return userId;
  });

  res.status(201).json({ id: createdId });
});

clientsAndUsersRouter.patch('/users/:id', requireRole('MANAGEMENT'), (req: AuthedRequest, res) => {
  const targetUserId = Number(req.params.id);
  const orgId = req.user!.organization_id;
  const existing = db
    .prepare('SELECT * FROM users WHERE id = ? AND organization_id = ?')
    .get(targetUserId, orgId) as Record<string, unknown> | undefined;

  if (!existing) {
    res.status(404).json({ error: 'User not found.' });
    return;
  }

  const {
    name,
    role_code,
    mobile_number,
    city,
    is_active,
    password,
    client_ids,
    max_active_cases,
    max_active_pos,
    default_weight,
    eligible_cities,
    eligible_buckets,
  } = req.body ?? {};

  if (targetUserId === req.user!.id && is_active === false) {
    res.status(400).json({ error: 'You cannot deactivate your own active management account.' });
    return;
  }

  const now = nowUtcIso();
  const cleanName = name !== undefined ? String(name).trim() : String(existing.name);
  const cleanRole =
    role_code === 'MANAGEMENT' || role_code === 'EMPLOYEE'
      ? role_code
      : (existing.role_code as 'MANAGEMENT' | 'EMPLOYEE');
  const activeFlag = is_active !== undefined ? (is_active ? 1 : 0) : Number(existing.is_active);
  const cleanMobile =
    mobile_number !== undefined
      ? mobile_number
        ? String(mobile_number).trim()
        : null
      : (existing.mobile_number as string | null);
  const cleanCity =
    city !== undefined ? (city ? String(city).trim() : null) : (existing.city as string | null);

  if (password && String(password).length < 8) {
    res.status(400).json({ error: 'Replacement password must be at least 8 characters.' });
    return;
  }

  withTransaction(() => {
    if (password) {
      db.prepare(
        `UPDATE users SET name = ?, role_code = ?, mobile_number = ?, city = ?, is_active = ?, password_hash = ?, updated_at = ?
         WHERE id = ?`
      ).run(cleanName, cleanRole, cleanMobile, cleanCity, activeFlag, hashPassword(String(password)), now, targetUserId);
    } else {
      db.prepare(
        `UPDATE users SET name = ?, role_code = ?, mobile_number = ?, city = ?, is_active = ?, updated_at = ?
         WHERE id = ?`
      ).run(cleanName, cleanRole, cleanMobile, cleanCity, activeFlag, now, targetUserId);
    }

    if (
      Boolean(password) ||
      cleanRole !== existing.role_code ||
      activeFlag !== Number(existing.is_active)
    ) {
      revokeAllUserSessions(targetUserId);
    }

    if (
      max_active_cases !== undefined ||
      max_active_pos !== undefined ||
      default_weight !== undefined ||
      eligible_cities !== undefined ||
      eligible_buckets !== undefined
    ) {
      const cap = db
        .prepare('SELECT * FROM executive_capacity_settings WHERE user_id = ?')
        .get(targetUserId) as Record<string, unknown> | undefined;

      const nextMaxCases =
        max_active_cases !== undefined ? Math.max(1, Number(max_active_cases)) : Number(cap?.max_active_cases ?? 250);
      const nextMaxPos =
        max_active_pos !== undefined
          ? parseAmountToPaise(max_active_pos) ?? Number(cap?.max_active_pos_paise ?? 2500000000)
          : Number(cap?.max_active_pos_paise ?? 2500000000);
      const nextWeight =
        default_weight !== undefined ? Math.max(0.1, Number(default_weight)) : Number(cap?.default_weight ?? 1.0);
      const nextCities =
        eligible_cities !== undefined
          ? JSON.stringify(eligible_cities)
          : String(cap?.eligible_cities_json ?? '[]');
      const nextBuckets =
        eligible_buckets !== undefined
          ? JSON.stringify(eligible_buckets)
          : String(cap?.eligible_buckets_json ?? '[]');

      db.prepare(
        `INSERT INTO executive_capacity_settings (
          organization_id, user_id, max_active_cases, max_active_pos_paise, default_weight,
          eligible_cities_json, eligible_buckets_json, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(user_id) DO UPDATE SET
          max_active_cases = excluded.max_active_cases,
          max_active_pos_paise = excluded.max_active_pos_paise,
          default_weight = excluded.default_weight,
          eligible_cities_json = excluded.eligible_cities_json,
          eligible_buckets_json = excluded.eligible_buckets_json,
          updated_at = excluded.updated_at`
      ).run(orgId, targetUserId, nextMaxCases, nextMaxPos, nextWeight, nextCities, nextBuckets, now);
    }

    if (Array.isArray(client_ids)) {
      db.prepare('DELETE FROM user_client_permissions WHERE user_id = ?').run(targetUserId);
      const insertPerm = db.prepare(
        `INSERT OR IGNORE INTO user_client_permissions (organization_id, user_id, client_id, can_view, can_manage, created_at)
         VALUES (?, ?, ?, 1, ?, ?)`
      );
      for (const cid of client_ids.map(Number).filter(Boolean)) {
        const validClient = db
          .prepare('SELECT id FROM clients WHERE id = ? AND organization_id = ?')
          .get(cid, orgId);
        if (validClient) {
          insertPerm.run(orgId, targetUserId, cid, cleanRole === 'MANAGEMENT' ? 1 : 0, now);
        }
      }
    }

    auditFromReq(req, {
      action: 'USER_UPDATED',
      entityType: 'user',
      entityId: targetUserId,
      before: { name: existing.name, role_code: existing.role_code, is_active: existing.is_active },
      after: { name: cleanName, role_code: cleanRole, is_active: activeFlag },
    });
  });

  res.json({ ok: true });
});

// --- SYSTEM SETTINGS ---

clientsAndUsersRouter.get('/settings', (req: AuthedRequest, res) => {
  const orgId = req.user!.organization_id;
  const rows = db
    .prepare('SELECT setting_key, setting_value_json, updated_at FROM system_settings WHERE organization_id = ?')
    .all(orgId) as { setting_key: string; setting_value_json: string; updated_at: string }[];

  const settings: Record<string, unknown> = {};
  for (const r of rows) {
    settings[r.setting_key] = JSON.parse(r.setting_value_json);
  }
  res.json({ settings });
});

clientsAndUsersRouter.put('/settings', requireRole('MANAGEMENT'), (req: AuthedRequest, res) => {
  const { key, value } = req.body ?? {};
  const cleanKey = String(key || '').trim();
  if (!cleanKey) {
    res.status(400).json({ error: 'Setting key is required.' });
    return;
  }

  const orgId = req.user!.organization_id;
  const now = nowUtcIso();
  const prev = db
    .prepare('SELECT setting_value_json FROM system_settings WHERE organization_id = ? AND setting_key = ?')
    .get(orgId, cleanKey) as { setting_value_json: string } | undefined;

  db.prepare(
    `INSERT INTO system_settings (organization_id, setting_key, setting_value_json, updated_by, updated_at)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(organization_id, setting_key) DO UPDATE SET
       setting_value_json = excluded.setting_value_json,
       updated_by = excluded.updated_by,
       updated_at = excluded.updated_at`
  ).run(orgId, cleanKey, JSON.stringify(value), req.user!.id, now);

  auditFromReq(req, {
    action: 'SETTING_UPDATED',
    entityType: 'system_setting',
    entityId: cleanKey,
    before: prev ? JSON.parse(prev.setting_value_json) : null,
    after: value,
  });

  res.json({ ok: true });
});

// --- AUDIT LOGS ---

clientsAndUsersRouter.get('/audit', requireRole('MANAGEMENT'), (req: AuthedRequest, res) => {
  const orgId = req.user!.organization_id;
  const page = Math.max(1, Number(req.query.page || 1));
  const pageSize = Math.min(100, Math.max(10, Number(req.query.pageSize || 25)));
  const search = String(req.query.search || '').trim();
  const action = String(req.query.action || '').trim();

  const where: string[] = ['a.organization_id = ?'];
  const params: (string | number)[] = [orgId];

  if (search) {
    where.push('(a.action LIKE ? OR a.entity_type LIKE ? OR a.entity_id LIKE ? OR u.name LIKE ?)');
    const q = `%${search}%`;
    params.push(q, q, q, q);
  }
  if (action) {
    where.push('a.action = ?');
    params.push(action);
  }

  const whereSql = where.join(' AND ');
  const total = (
    db
      .prepare(`SELECT COUNT(*) AS cnt FROM audit_logs a LEFT JOIN users u ON u.id = a.user_id WHERE ${whereSql}`)
      .get(...params) as { cnt: number }
  ).cnt;

  const rows = db
    .prepare(
      `SELECT a.*, u.name AS user_name, u.email AS user_email, cl.name AS client_name
       FROM audit_logs a
       LEFT JOIN users u ON u.id = a.user_id
       LEFT JOIN clients cl ON cl.id = a.client_id
       WHERE ${whereSql}
       ORDER BY a.id DESC
       LIMIT ? OFFSET ?`
    )
    .all(...params, pageSize, (page - 1) * pageSize);

  res.json({ rows, total, page, pageSize });
});

// --- ORGANIZATION PROFILE ---

clientsAndUsersRouter.get('/organizations/current', (req: AuthedRequest, res) => {
  const org = db
    .prepare('SELECT id, name, code, is_demo, created_at, updated_at FROM organizations WHERE id = ?')
    .get(req.user!.organization_id);
  if (!org) {
    res.status(404).json({ error: 'Organization not found.' });
    return;
  }
  res.json({ organization: org });
});

clientsAndUsersRouter.patch('/organizations/current', requireRole('MANAGEMENT'), (req: AuthedRequest, res) => {
  const name = String(req.body?.name || '').trim();
  if (!name) {
    res.status(400).json({ error: 'Organization name cannot be blank.' });
    return;
  }
  const orgId = req.user!.organization_id;
  const prev = db.prepare('SELECT name FROM organizations WHERE id = ?').get(orgId) as { name: string } | undefined;
  const now = nowUtcIso();

  db.prepare('UPDATE organizations SET name = ?, updated_at = ? WHERE id = ?').run(name, now, orgId);

  auditFromReq(req, {
    action: 'ORGANIZATION_UPDATED',
    entityType: 'organization',
    entityId: orgId,
    before: prev,
    after: { name },
  });

  const updated = db
    .prepare('SELECT id, name, code, is_demo, created_at, updated_at FROM organizations WHERE id = ?')
    .get(orgId);
  res.json({ organization: updated });
});

// --- CLIENT SETTINGS ---

clientsAndUsersRouter.get('/clients/:id/settings', requireRole('MANAGEMENT'), (req: AuthedRequest, res) => {
  const clientId = Number(req.params.id);
  const orgId = req.user!.organization_id;
  const client = db
    .prepare('SELECT id, name, code FROM clients WHERE id = ? AND organization_id = ?')
    .get(clientId, orgId);
  if (!client) {
    res.status(404).json({ error: 'Client not found.' });
    return;
  }

  const rows = db
    .prepare('SELECT setting_key, setting_value_json, updated_at FROM client_settings WHERE client_id = ? AND organization_id = ?')
    .all(clientId, orgId) as Array<{ setting_key: string; setting_value_json: string; updated_at: string }>;

  const settings: Record<string, unknown> = {};
  for (const r of rows) {
    settings[r.setting_key] = JSON.parse(r.setting_value_json);
  }
  res.json({ client, settings });
});

clientsAndUsersRouter.put('/clients/:id/settings', requireRole('MANAGEMENT'), (req: AuthedRequest, res) => {
  const clientId = Number(req.params.id);
  const orgId = req.user!.organization_id;
  const client = db
    .prepare('SELECT id FROM clients WHERE id = ? AND organization_id = ?')
    .get(clientId, orgId);
  if (!client) {
    res.status(404).json({ error: 'Client not found.' });
    return;
  }

  const key = String(req.body?.key || '').trim();
  const value = req.body?.value;
  if (!key) {
    res.status(400).json({ error: 'Client setting key is required.' });
    return;
  }

  const prev = db
    .prepare('SELECT setting_value_json FROM client_settings WHERE client_id = ? AND setting_key = ?')
    .get(clientId, key) as { setting_value_json: string } | undefined;

  const now = nowUtcIso();
  db.prepare(
    `INSERT INTO client_settings (organization_id, client_id, setting_key, setting_value_json, updated_at)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(client_id, setting_key) DO UPDATE SET
       setting_value_json = excluded.setting_value_json,
       updated_at = excluded.updated_at`
  ).run(orgId, clientId, key, JSON.stringify(value ?? null), now);

  auditFromReq(req, {
    clientId,
    action: 'CLIENT_SETTING_UPDATED',
    entityType: 'client_setting',
    entityId: `${clientId}:${key}`,
    before: prev ? JSON.parse(prev.setting_value_json) : null,
    after: value,
  });

  res.json({ ok: true });
});

// --- SANITIZED ORGANIZATION BACKUP EXPORT ---

clientsAndUsersRouter.get('/settings/backup.db', requireRole('MANAGEMENT'), (_req: AuthedRequest, res) => {
  res.status(410).json({
    error: 'Raw database binary export is disabled for security. Use POST /api/v1/settings/export-org-backup with password confirmation.',
  });
});

clientsAndUsersRouter.post('/settings/export-org-backup', requireRole('MANAGEMENT'), (req: AuthedRequest, res) => {
  const userId = req.user!.id;
  const orgId = req.user!.organization_id;

  if (!checkRateLimit('org_backup_export', String(userId), 5, 60_000)) {
    res.status(429).json({ error: 'Too many backup export requests. Please wait one minute.' });
    return;
  }

  const currentPassword = String(req.body?.currentPassword || '');
  if (!currentPassword) {
    res.status(400).json({ error: 'Current password confirmation is required to export organization backup.' });
    return;
  }

  const userRow = db
    .prepare('SELECT password_hash FROM users WHERE id = ? AND organization_id = ?')
    .get(userId, orgId) as { password_hash: string } | undefined;

  if (!userRow || !verifyPassword(currentPassword, userRow.password_hash)) {
    res.status(401).json({ error: 'Invalid password confirmation.' });
    return;
  }

  const payload = {
    exported_at: nowUtcIso(),
    schema_version: '2026.1',
    organization: db
      .prepare('SELECT id, name, code, is_demo, created_at, updated_at FROM organizations WHERE id = ?')
      .get(orgId),
    clients: db
      .prepare('SELECT id, organization_id, name, code, contact_email, is_active, created_at, updated_at FROM clients WHERE organization_id = ?')
      .all(orgId),
    users: db
      .prepare(
        'SELECT id, organization_id, name, email, role_code, mobile_number, city, is_active, created_at, updated_at FROM users WHERE organization_id = ?'
      )
      .all(orgId),
    user_client_permissions: db
      .prepare('SELECT id, organization_id, user_id, client_id, can_view, can_manage, created_at FROM user_client_permissions WHERE organization_id = ?')
      .all(orgId),
    executive_capacity_settings: db
      .prepare('SELECT * FROM executive_capacity_settings WHERE organization_id = ?')
      .all(orgId),
    system_settings: db
      .prepare('SELECT * FROM system_settings WHERE organization_id = ?')
      .all(orgId),
    client_settings: db
      .prepare('SELECT * FROM client_settings WHERE organization_id = ?')
      .all(orgId),
    cases: db.prepare('SELECT * FROM cases WHERE organization_id = ?').all(orgId),
    case_attributes_history: db.prepare('SELECT * FROM case_attributes_history WHERE organization_id = ?').all(orgId),
    case_ownership_history: db.prepare('SELECT * FROM case_ownership_history WHERE organization_id = ?').all(orgId),
    case_feedback: db.prepare('SELECT * FROM case_feedback WHERE organization_id = ?').all(orgId),
    case_status_history: db.prepare('SELECT * FROM case_status_history WHERE organization_id = ?').all(orgId),
    case_notes: db.prepare('SELECT * FROM case_notes WHERE organization_id = ?').all(orgId),
    case_documents_metadata: db.prepare('SELECT * FROM case_documents WHERE organization_id = ?').all(orgId),
    case_release_requests: db.prepare('SELECT * FROM case_release_requests WHERE organization_id = ?').all(orgId),
    case_release_history: db.prepare('SELECT * FROM case_release_history WHERE organization_id = ?').all(orgId),
    case_transfer_requests: db.prepare('SELECT * FROM case_transfer_requests WHERE organization_id = ?').all(orgId),
    case_transfer_request_items: db
      .prepare(
        `SELECT i.* FROM case_transfer_request_items i
         JOIN case_transfer_requests r ON r.id = i.transfer_request_id
         WHERE r.organization_id = ?`
      )
      .all(orgId),
    allocation_strategies: db.prepare('SELECT * FROM allocation_strategies WHERE organization_id = ?').all(orgId),
    allocation_batches: db.prepare('SELECT * FROM allocation_batches WHERE organization_id = ?').all(orgId),
    allocation_batch_items: db
      .prepare(
        `SELECT i.* FROM allocation_batch_items i
         JOIN allocation_batches b ON b.id = i.batch_id
         WHERE b.organization_id = ?`
      )
      .all(orgId),
    allocation_batch_errors: db
      .prepare(
        `SELECT e.* FROM allocation_batch_errors e
         JOIN allocation_batches b ON b.id = e.batch_id
         WHERE b.organization_id = ?`
      )
      .all(orgId),
    payment_transactions: db.prepare('SELECT * FROM payment_transactions WHERE organization_id = ?').all(orgId),
    payment_reversals: db
      .prepare(
        `SELECT r.* FROM payment_reversals r
         JOIN payment_transactions p ON p.id = r.payment_transaction_id
         WHERE p.organization_id = ?`
      )
      .all(orgId),
    payment_decisions: db
      .prepare(
        `SELECT d.* FROM payment_decisions d
         JOIN payment_transactions p ON p.id = d.payment_transaction_id
         WHERE p.organization_id = ?`
      )
      .all(orgId),
    case_settlements: db.prepare('SELECT * FROM case_settlements WHERE organization_id = ?').all(orgId),
    case_settlement_events: db.prepare('SELECT * FROM case_settlement_events WHERE organization_id = ?').all(orgId),
    rollback_cases: db.prepare('SELECT * FROM rollback_cases WHERE organization_id = ?').all(orgId),
    audit_logs: db.prepare('SELECT * FROM audit_logs WHERE organization_id = ?').all(orgId),
  };

  auditFromReq(req, {
    action: 'ORG_SANITIZED_BACKUP_EXPORTED',
    entityType: 'organization',
    entityId: orgId,
  });

  const stamp = nowUtcIso().slice(0, 10);
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="mahavtaar_org_${orgId}_backup_${stamp}.json"`);
  res.send(JSON.stringify(payload, null, 2));
});
