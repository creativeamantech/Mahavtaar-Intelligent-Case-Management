<?php

declare(strict_types=1);

namespace App\Core;

use DateTimeImmutable;
use DateTimeZone;
use Throwable;

final class Time
{
    private static ?DateTimeZone $utc = null;
    private static ?DateTimeZone $ist = null;

    public static function utcZone(): DateTimeZone
    {
        return self::$utc ??= new DateTimeZone('UTC');
    }

    public static function istZone(): DateTimeZone
    {
        return self::$ist ??= new DateTimeZone('Asia/Kolkata');
    }

    public static function nowUtcDb(): string
    {
        return (new DateTimeImmutable('now', self::utcZone()))->format('Y-m-d H:i:s.v');
    }

    public static function nowUtcIso(): string
    {
        return (new DateTimeImmutable('now', self::utcZone()))->format('Y-m-d\TH:i:s.v\Z');
    }

    public static function addMinutesDb(int $minutes): string
    {
        return (new DateTimeImmutable("+{$minutes} minutes", self::utcZone()))->format('Y-m-d H:i:s.v');
    }

    public static function addHoursDb(int $hours): string
    {
        return (new DateTimeImmutable("+{$hours} hours", self::utcZone()))->format('Y-m-d H:i:s.v');
    }

    /**
     * Converts MySQL DATETIME(3) "Y-m-d H:i:s.v" string to UTC ISO-8601 string.
     */
    public static function dbToIso(?string $dbTimestamp): ?string
    {
        if ($dbTimestamp === null || trim($dbTimestamp) === '') {
            return null;
        }
        $trimmed = trim($dbTimestamp);
        if (str_contains($trimmed, 'T') && str_ends_with($trimmed, 'Z')) {
            return $trimmed;
        }
        try {
            $dt = new DateTimeImmutable($trimmed, self::utcZone());
            return $dt->format('Y-m-d\TH:i:s.v\Z');
        } catch (Throwable) {
            return $trimmed;
        }
    }

    /**
     * Converts ISO-8601 string (or naive IST YYYY-MM-DD HH:mm:ss) to MySQL UTC DATETIME(3).
     */
    public static function isoToDb(?string $iso): ?string
    {
        if ($iso === null || trim($iso) === '') {
            return null;
        }
        try {
            $dt = new DateTimeImmutable(trim($iso), self::utcZone());
            return $dt->setTimezone(self::utcZone())->format('Y-m-d H:i:s.v');
        } catch (Throwable) {
            return null;
        }
    }

    /**
     * Strictly parses payment date & time into UTC DATETIME(3) ("Y-m-d H:i:s.000").
     * Naive Indian business dates/times are interpreted in Asia/Kolkata (+05:30).
     */
    public static function parsePaymentTimestampToDb(mixed $rawDate, mixed $rawTime = null): ?string
    {
        if ($rawDate === null) {
            return null;
        }

        if (is_numeric($rawDate) && !is_string($rawDate)) {
            $num = (float) $rawDate;
            if ($num < 20000 || $num > 80000) {
                return null;
            }
            $utcDays = (int) floor($num - 25569);
            $d = (new DateTimeImmutable('@' . ($utcDays * 86400)))->setTimezone(self::utcZone());
            $timePart = self::parseTimePart($rawTime);
            if ($timePart === null) {
                return null;
            }
            return self::istPartsToUtcDb(
                (int) $d->format('Y'),
                (int) $d->format('m'),
                (int) $d->format('d'),
                $timePart['hh'],
                $timePart['mi'],
                $timePart['ss']
            );
        }

        $dateStr = trim((string) $rawDate);
        if ($dateStr === '') {
            return null;
        }

        if (preg_match('/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/', $dateStr)) {
            try {
                $dt = new DateTimeImmutable($dateStr);
                return $dt->setTimezone(self::utcZone())->format('Y-m-d H:i:s.v');
            } catch (Throwable) {
                return null;
            }
        }

        $dPart = $dateStr;
        $tPartRaw = $rawTime;
        if (preg_match('/^(\d{4}-\d{2}-\d{2}|\d{2}[\/-]\d{2}[\/-]\d{4})[\sT](\d{1,2}:\d{2}(:\d{2})?)$/', $dateStr, $cm)) {
            $dPart = $cm[1];
            if ($tPartRaw === null || trim((string) $tPartRaw) === '') {
                $tPartRaw = $cm[2];
            }
        }

        $timePart = self::parseTimePart($tPartRaw);
        if ($timePart === null) {
            return null;
        }

        if (preg_match('/^(\d{4})-(\d{2})-(\d{2})$/', $dPart, $isoM)) {
            $year = (int) $isoM[1];
            $month = (int) $isoM[2];
            $day = (int) $isoM[3];
        } elseif (preg_match('/^(\d{2})[\/-](\d{2})[\/-](\d{4})$/', $dPart, $dmyM)) {
            $day = (int) $dmyM[1];
            $month = (int) $dmyM[2];
            $year = (int) $dmyM[3];
        } else {
            return null;
        }

        if (!checkdate($month, $day, $year)) {
            return null;
        }

        return self::istPartsToUtcDb($year, $month, $day, $timePart['hh'], $timePart['mi'], $timePart['ss']);
    }

    private static function parseTimePart(mixed $rawTime): ?array
    {
        if ($rawTime === null || trim((string) $rawTime) === '') {
            return null;
        }
        if (is_numeric($rawTime) && !is_string($rawTime) && (float) $rawTime >= 0 && (float) $rawTime < 1) {
            $totalSec = (int) round(((float) $rawTime) * 86400);
            return [
                'hh' => intdiv($totalSec, 3600) % 24,
                'mi' => intdiv($totalSec % 3600, 60),
                'ss' => $totalSec % 60,
            ];
        }
        $s = trim((string) $rawTime);
        if (!preg_match('/^(\d{1,2}):(\d{2})(?::(\d{2}))?(?:\s*(AM|PM))?$/i', $s, $m)) {
            return null;
        }
        $hh = (int) $m[1];
        $mi = (int) $m[2];
        $ss = isset($m[3]) && $m[3] !== '' ? (int) $m[3] : 0;
        $ampm = strtoupper($m[4] ?? '');
        if ($ampm === 'PM' && $hh < 12) {
            $hh += 12;
        }
        if ($ampm === 'AM' && $hh === 12) {
            $hh = 0;
        }
        if ($hh < 0 || $hh > 23 || $mi < 0 || $mi > 59 || $ss < 0 || $ss > 59) {
            return null;
        }
        return ['hh' => $hh, 'mi' => $mi, 'ss' => $ss];
    }

    private static function istPartsToUtcDb(int $year, int $month, int $day, int $hh, int $mi, int $ss): ?string
    {
        $str = sprintf('%04d-%02d-%02d %02d:%02d:%02d', $year, $month, $day, $hh, $mi, $ss);
        try {
            $dt = new DateTimeImmutable($str, self::istZone());
            return $dt->setTimezone(self::utcZone())->format('Y-m-d H:i:s.000');
        } catch (Throwable) {
            return null;
        }
    }
}
