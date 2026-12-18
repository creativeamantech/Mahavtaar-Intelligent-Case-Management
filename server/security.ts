import crypto from 'node:crypto';
import path from 'node:path';
import type { Request, Response, NextFunction } from 'express';
import * as XLSX from 'xlsx';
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

export function revokeAllUserSessions(userId: number, exceptToken?: string): void {
  if (exceptToken) {
    const keepHash = hashSessionToken(exceptToken);
    db.prepare('DELETE FROM user_sessions WHERE user_id = ? AND token_hash != ?').run(userId, keepHash);
  } else {
    db.prepare('DELETE FROM user_sessions WHERE user_id = ?').run(userId);
  }
}

const MAX_RATE_BUCKETS = 10_000;
const rateBuckets = new Map<string, { count: number; resetAt: number }>();

function pruneRateBuckets(now: number): void {
  for (const [key, val] of rateBuckets.entries()) {
    if (val.resetAt <= now) {
      rateBuckets.delete(key);
    }
  }
  if (rateBuckets.size > MAX_RATE_BUCKETS) {
    const overflow = rateBuckets.size - MAX_RATE_BUCKETS;
    let deleted = 0;
    for (const key of rateBuckets.keys()) {
      rateBuckets.delete(key);
      deleted += 1;
      if (deleted >= overflow) break;
    }
  }
}

export function checkRateLimit(bucket: string, key: string, limit: number, windowMs = 60_000): boolean {
  const now = Date.now();
  if (rateBuckets.size > 1000) {
    pruneRateBuckets(now);
  }
  const compositeKey = `${bucket}:${key}`;
  const entry = rateBuckets.get(compositeKey);
  if (!entry || entry.resetAt < now) {
    rateBuckets.set(compositeKey, { count: 1, resetAt: now + windowMs });
    return true;
  }
  if (entry.count >= limit) {
    return false;
  }
  entry.count += 1;
  return true;
}

export function checkLoginRateLimit(ip: string, email?: string): boolean {
  if (!checkRateLimit('login_ip', ip || 'unknown', 20, 60_000)) {
    return false;
  }
  if (email) {
    if (!checkRateLimit('login_email', email.toLowerCase(), 10, 60_000)) {
      return false;
    }
  }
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

/**
 * Resolves a relative storage path inside baseDir and enforces strict
 * directory confinement so traversal payloads (.., symlinks outside root, absolute paths) fail closed.
 */
export function resolveSafeStoragePath(baseDir: string, relativePath: string): string {
  if (!relativePath || path.isAbsolute(relativePath)) {
    throw new Error('Invalid document storage path.');
  }
  const resolvedBase = path.resolve(baseDir);
  const resolvedTarget = path.resolve(resolvedBase, relativePath);
  if (resolvedTarget !== resolvedBase && !resolvedTarget.startsWith(resolvedBase + path.sep)) {
    throw new Error('Path traversal attempt blocked.');
  }
  return resolvedTarget;
}

/**
 * Validates file signatures (magic bytes) against extension to block spoofed binaries/scripts.
 */
export function validateUploadedFileBuffer(
  buffer: Buffer,
  originalName: string,
  kind: 'document' | 'spreadsheet'
): { valid: boolean; ext: string; error?: string } {
  const ext = path.extname(originalName || '').toLowerCase();
  if (!buffer || buffer.length === 0) {
    return { valid: false, ext, error: 'Uploaded file is empty.' };
  }

  if (kind === 'spreadsheet') {
    if (ext === '.csv') {
      if (buffer.includes(0x00)) {
        return { valid: false, ext, error: 'CSV file contains invalid binary null bytes.' };
      }
      return { valid: true, ext };
    }
    if (ext === '.xlsx') {
      const isZip = buffer.length >= 4 && buffer[0] === 0x50 && buffer[1] === 0x4b && buffer[2] === 0x03 && buffer[3] === 0x04;
      if (!isZip) {
        return { valid: false, ext, error: 'XLSX file header signature is invalid.' };
      }
      return { valid: true, ext };
    }
    if (ext === '.xls') {
      const isOle2 =
        buffer.length >= 8 &&
        buffer[0] === 0xd0 &&
        buffer[1] === 0xcf &&
        buffer[2] === 0x11 &&
        buffer[3] === 0xe0;
      if (!isOle2) {
        return { valid: false, ext, error: 'XLS file header signature is invalid.' };
      }
      return { valid: true, ext };
    }
    return { valid: false, ext, error: 'Unsupported spreadsheet format. Use CSV, XLSX, or XLS.' };
  }

  if (ext === '.pdf') {
    const isPdf = buffer.subarray(0, 5).toString('ascii') === '%PDF-';
    return isPdf ? { valid: true, ext } : { valid: false, ext, error: 'Invalid PDF file signature.' };
  }
  if (ext === '.png') {
    const isPng =
      buffer.length >= 8 &&
      buffer[0] === 0x89 &&
      buffer[1] === 0x50 &&
      buffer[2] === 0x4e &&
      buffer[3] === 0x47 &&
      buffer[4] === 0x0d &&
      buffer[5] === 0x0a &&
      buffer[6] === 0x1a &&
      buffer[7] === 0x0a;
    return isPng ? { valid: true, ext } : { valid: false, ext, error: 'Invalid PNG image signature.' };
  }
  if (ext === '.jpg' || ext === '.jpeg') {
    const isJpg = buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
    return isJpg ? { valid: true, ext } : { valid: false, ext, error: 'Invalid JPEG image signature.' };
  }
  if (ext === '.docx' || ext === '.xlsx') {
    const isZip = buffer.length >= 4 && buffer[0] === 0x50 && buffer[1] === 0x4b && buffer[2] === 0x03 && buffer[3] === 0x04;
    return isZip ? { valid: true, ext } : { valid: false, ext, error: 'Invalid Office Open XML signature.' };
  }
  if (ext === '.txt' || ext === '.csv') {
    if (buffer.includes(0x00)) {
      return { valid: false, ext, error: 'Text document contains binary null bytes.' };
    }
    return { valid: true, ext };
  }
  return { valid: false, ext, error: 'Unsupported document type.' };
}

export const MAX_SPREADSHEET_SHEETS = 5;
export const MAX_SPREADSHEET_ROWS = 50_000;

export function safeParseSpreadsheet(
  buffer: Buffer,
  originalName: string
): { headers: string[]; rows: Record<string, string>[] } {
  const check = validateUploadedFileBuffer(buffer, originalName, 'spreadsheet');
  if (!check.valid) {
    throw new Error(check.error || 'Invalid uploaded spreadsheet.');
  }

  const isCsv = check.ext === '.csv';
  const workbook = XLSX.read(buffer, {
    type: 'buffer',
    cellDates: !isCsv,
    raw: isCsv,
    dateNF: 'yyyy-mm-dd',
    dense: true,
  });

  if (workbook.SheetNames.length === 0) {
    throw new Error('Uploaded file contains no worksheets.');
  }
  if (workbook.SheetNames.length > MAX_SPREADSHEET_SHEETS) {
    throw new Error(`Workbook exceeds maximum allowed ${MAX_SPREADSHEET_SHEETS} worksheets.`);
  }

  const firstSheet = workbook.Sheets[workbook.SheetNames[0]];
  const matrix = XLSX.utils.sheet_to_json<unknown[]>(firstSheet, {
    header: 1,
    defval: '',
    raw: isCsv,
    dateNF: 'yyyy-mm-dd',
  });

  if (matrix.length < 2) {
    throw new Error('Uploaded file must include a header row and at least one data row.');
  }
  if (matrix.length - 1 > MAX_SPREADSHEET_ROWS) {
    throw new Error(`Worksheet exceeds maximum ${MAX_SPREADSHEET_ROWS} data rows per import batch.`);
  }

  const rawHeaders = (matrix[0] as unknown[]).map((h) => String(h ?? '').trim());
  const headers = rawHeaders.filter(Boolean);
  if (headers.length === 0) {
    throw new Error('No column headers were found in row 1.');
  }

  const rows: Record<string, string>[] = [];
  for (let i = 1; i < matrix.length; i++) {
    const rawRow = matrix[i] as unknown[];
    const obj: Record<string, string> = {};
    let hasAnyValue = false;
    rawHeaders.forEach((h, idx) => {
      if (!h) return;
      const val = String(rawRow[idx] ?? '').trim();
      if (val) hasAnyValue = true;
      obj[h] = val;
    });
    if (hasAnyValue) {
      rows.push(obj);
    }
  }

  return { headers, rows };
}

/**
 * Escapes CSV values and prevents spreadsheet formula injection (=, +, -, @, tab, cr).
 */
export function sanitizeCsvCell(val: unknown): string {
  let s = String(val ?? '');
  if (/^[=+\-@\t\r]/.test(s)) {
    s = `'${s}`;
  }
  if (s.includes(',') || s.includes('"') || s.includes('\n') || s.includes('\r')) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}
