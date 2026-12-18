import crypto from 'node:crypto';
import type { Request, Response, NextFunction } from 'express';
import { db, nowUtcIso } from './db.ts';

export type UserRole = 'MANAGEMENT' | 'EMPLOYEE';

export interface AuthUser {
  id: number;
  organization_id: number;
  organization_name: string;
  is_demo: boolean;
  name: string;
  email: string;
  role_code: UserRole;
  mobile_number: string | null;
  city: string | null;
}

export interface AuthedRequest extends Request {
  user?: AuthUser;
  requestRef?: string;
}

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `scrypt$${salt}$${derived}`;
}

export function verifyPassword(password: string, storedHash: string): boolean {
  const parts = storedHash.split('$');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  const [, salt, hexHash] = parts;
  const expected = Buffer.from(hexHash, 'hex');
  const actual = crypto.scryptSync(password, salt, 64);
  if (expected.length !== actual.length) return false;
  return crypto.timingSafeEqual(expected, actual);
}

export function hashSessionToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

export function createSession(
  userId: number,
  ipAddress: string | null,
  userAgent: string | null
): { token: string; expiresAt: string } {
  const token = crypto.randomBytes(32).toString('hex');
  const tokenHash = hashSessionToken(token);
  const expiresAt = new Date(Date.now() + 12 * 60 * 60 * 1000).toISOString();
  const createdAt = nowUtcIso();

  db.prepare(
    `INSERT INTO user_sessions (user_id, token_hash, expires_at, ip_address, user_agent, created_at)
     VALUES (?, ?, ?, ?, ?, ?)`
  ).run(userId, tokenHash, expiresAt, ipAddress, userAgent, createdAt);

  return { token, expiresAt };
}

export function revokeSession(token: string): void {
  const tokenHash = hashSessionToken(token);
  db.prepare('DELETE FROM user_sessions WHERE token_hash = ?').run(tokenHash);
}

const loginAttempts = new Map<string, { count: number; resetAt: number }>();

export function checkLoginRateLimit(ip: string): boolean {
  const now = Date.now();
  const entry = loginAttempts.get(ip);
  if (!entry || entry.resetAt < now) {
    loginAttempts.set(ip, { count: 1, resetAt: now + 60_000 });
    return true;
  }
  if (entry.count >= 20) {
    return false;
  }
  entry.count += 1;
  return true;
}

export function attachRequestRef(req: AuthedRequest, _res: Response, next: NextFunction): void {
  req.requestRef = crypto.randomUUID();
  next();
}

export function requireAuth(req: AuthedRequest, res: Response, next: NextFunction): void {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    res.status(401).json({ error: 'Authentication required.' });
    return;
  }
  const token = authHeader.slice(7).trim();
  if (!token) {
    res.status(401).json({ error: 'Authentication required.' });
    return;
  }

  const tokenHash = hashSessionToken(token);
  const row = db
    .prepare(
      `SELECT s.expires_at, u.id, u.organization_id, u.name, u.email, u.role_code,
              u.mobile_number, u.city, u.is_active, o.name AS organization_name, o.is_demo
       FROM user_sessions s
       JOIN users u ON u.id = s.user_id
       JOIN organizations o ON o.id = u.organization_id
       WHERE s.token_hash = ?`
    )
    .get(tokenHash) as
    | {
        expires_at: string;
        id: number;
        organization_id: number;
        name: string;
        email: string;
        role_code: UserRole;
        mobile_number: string | null;
        city: string | null;
        is_active: number;
        organization_name: string;
        is_demo: number;
      }
    | undefined;

  if (!row || !row.is_active) {
    res.status(401).json({ error: 'Session is invalid or user is inactive.' });
    return;
  }

  if (new Date(row.expires_at).getTime() <= Date.now()) {
    db.prepare('DELETE FROM user_sessions WHERE token_hash = ?').run(tokenHash);
    res.status(401).json({ error: 'Session expired. Please sign in again.' });
    return;
  }

  req.user = {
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
  next();
}

export function requireRole(role: UserRole) {
  return (req: AuthedRequest, res: Response, next: NextFunction): void => {
    if (!req.user) {
      res.status(401).json({ error: 'Authentication required.' });
      return;
    }
    if (req.user.role_code !== role) {
      res.status(403).json({ error: 'Forbidden: insufficient role permissions.' });
      return;
    }
    next();
  };
}

export function userCanAccessClient(user: AuthUser, clientId: number): boolean {
  const client = db
    .prepare('SELECT id FROM clients WHERE id = ? AND organization_id = ?')
    .get(clientId, user.organization_id);
  if (!client) return false;

  if (user.role_code === 'MANAGEMENT') {
    const explicit = db
      .prepare('SELECT can_view FROM user_client_permissions WHERE user_id = ? AND client_id = ?')
      .get(user.id, clientId) as { can_view: number } | undefined;
    return explicit ? Boolean(explicit.can_view) : true;
  }

  const perm = db
    .prepare('SELECT can_view FROM user_client_permissions WHERE user_id = ? AND client_id = ?')
    .get(user.id, clientId) as { can_view: number } | undefined;
  return Boolean(perm && perm.can_view);
}

export function getAuthorizedClientIds(user: AuthUser): number[] {
  if (user.role_code === 'MANAGEMENT') {
    const rows = db
      .prepare('SELECT id FROM clients WHERE organization_id = ? ORDER BY name ASC')
      .all(user.organization_id) as { id: number }[];
    return rows.map((r) => r.id);
  }
  const rows = db
    .prepare(
      `SELECT c.id FROM clients c
       JOIN user_client_permissions p ON p.client_id = c.id
       WHERE c.organization_id = ? AND p.user_id = ? AND p.can_view = 1
       ORDER BY c.name ASC`
    )
    .all(user.organization_id, user.id) as { id: number }[];
  return rows.map((r) => r.id);
}
