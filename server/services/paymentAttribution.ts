import { db } from '../db.ts';

/**
 * Strictly parses payment date & time into UTC ISO-8601.
 * Naive Indian business dates/times are interpreted in Asia/Kolkata (+05:30) and converted to UTC.
 * Never guesses missing dates or substitutes upload time.
 */
export function parsePaymentTimestampUtc(rawDate: unknown, rawTime?: unknown): string | null {
  if (rawDate === null || rawDate === undefined) return null;

  // Handle Excel serial date numbers strictly when numeric
  if (typeof rawDate === 'number' && Number.isFinite(rawDate)) {
    if (rawDate < 20000 || rawDate > 80000) return null;
    const utcDays = Math.floor(rawDate - 25569);
    const baseMs = utcDays * 86400_000;
    const d = new Date(baseMs);
    const yyyy = d.getUTCFullYear();
    const mm = String(d.getUTCMonth() + 1).padStart(2, '0');
    const dd = String(d.getUTCDate()).padStart(2, '0');
    const timePart = parseTimePart(rawTime);
    if (!timePart) return null;
    return istPartsToUtcIso(yyyy, Number(mm), Number(dd), timePart.hh, timePart.mi, timePart.ss);
  }

  const dateStr = String(rawDate).trim();
  if (!dateStr) return null;

  // If full ISO with timezone already
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/.test(dateStr)) {
    const parsed = new Date(dateStr);
    return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
  }

  // Split combined date-time string if rawTime wasn't passed separately
  let dPart = dateStr;
  let tPartRaw: unknown = rawTime;
  const combinedMatch = dateStr.match(/^(\d{4}-\d{2}-\d{2}|\d{2}[/-]\d{2}[/-]\d{4})[\sT](\d{1,2}:\d{2}(:\d{2})?)$/);
  if (combinedMatch) {
    dPart = combinedMatch[1];
    if (!tPartRaw || String(tPartRaw).trim() === '') {
      tPartRaw = combinedMatch[2];
    }
  }

  const timePart = parseTimePart(tPartRaw);
  if (!timePart) return null;

  let year: number;
  let month: number;
  let day: number;

  const isoDate = dPart.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  const dmyDate = dPart.match(/^(\d{2})[/-](\d{2})[/-](\d{4})$/);
  if (isoDate) {
    year = Number(isoDate[1]);
    month = Number(isoDate[2]);
    day = Number(isoDate[3]);
  } else if (dmyDate) {
    day = Number(dmyDate[1]);
    month = Number(dmyDate[2]);
    year = Number(dmyDate[3]);
  } else {
    return null;
  }

  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  return istPartsToUtcIso(year, month, day, timePart.hh, timePart.mi, timePart.ss);
}

function parseTimePart(rawTime: unknown): { hh: number; mi: number; ss: number } | null {
  if (rawTime === null || rawTime === undefined || String(rawTime).trim() === '') {
    return null;
  }
  if (typeof rawTime === 'number' && Number.isFinite(rawTime) && rawTime >= 0 && rawTime < 1) {
    const totalSec = Math.round(rawTime * 86400);
    const hh = Math.floor(totalSec / 3600) % 24;
    const mi = Math.floor((totalSec % 3600) / 60);
    const ss = totalSec % 60;
    return { hh, mi, ss };
  }
  const s = String(rawTime).trim();
  const m = s.match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?(?:\s*(AM|PM))?$/i);
  if (!m) return null;
  let hh = Number(m[1]);
  const mi = Number(m[2]);
  const ss = Number(m[3] || 0);
  const ampm = m[4]?.toUpperCase();
  if (ampm === 'PM' && hh < 12) hh += 12;
  if (ampm === 'AM' && hh === 12) hh = 0;
  if (hh < 0 || hh > 23 || mi < 0 || mi > 59 || ss < 0 || ss > 59) return null;
  return { hh, mi, ss };
}

function istPartsToUtcIso(
  year: number,
  month: number,
  day: number,
  hh: number,
  mi: number,
  ss: number
): string | null {
  const istStr = `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(
    day
  ).padStart(2, '0')}T${String(hh).padStart(2, '0')}:${String(mi).padStart(2, '0')}:${String(
    ss
  ).padStart(2, '0')}+05:30`;
  const d = new Date(istStr);
  if (Number.isNaN(d.getTime())) return null;
  // Validate calendar rollover (e.g. Feb 30)
  const check = new Date(d.getTime() + 5.5 * 3600_000);
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() + 1 !== month ||
    check.getUTCDate() !== day
  ) {
    return null;
  }
  return d.toISOString();
}

export interface OwnershipResolution {
  attributionStatus: 'ATTRIBUTED' | 'UNATTRIBUTED_EXCEPTION' | 'AMBIGUOUS';
  attributedOwnerId: number | null;
  ownershipHistoryId: number | null;
}

/**
 * Resolves historical ownership using strict half-open intervals [assigned_at, released_at).
 * Never guesses when no interval contains actualPaymentUtc.
 */
export function resolveOwnershipAtTimestamp(
  caseId: number,
  actualPaymentUtc: string
): OwnershipResolution {
  const matches = db
    .prepare(
      `SELECT id, owner_id
       FROM case_ownership_history
       WHERE case_id = ?
         AND assigned_at <= ?
         AND (released_at IS NULL OR ? < released_at)
       ORDER BY assigned_at ASC`
    )
    .all(caseId, actualPaymentUtc, actualPaymentUtc) as Array<{ id: number; owner_id: number }>;

  if (matches.length === 1) {
    return {
      attributionStatus: 'ATTRIBUTED',
      attributedOwnerId: matches[0].owner_id,
      ownershipHistoryId: matches[0].id,
    };
  }
  if (matches.length > 1) {
    return {
      attributionStatus: 'AMBIGUOUS',
      attributedOwnerId: null,
      ownershipHistoryId: null,
    };
  }
  return {
    attributionStatus: 'UNATTRIBUTED_EXCEPTION',
    attributedOwnerId: null,
    ownershipHistoryId: null,
  };
}
