<?php

declare(strict_types=1);

namespace App\Core;

use InvalidArgumentException;

/**
 * Exact integer-paise monetary parser & MySQL DECIMAL(15,2) converter.
 * Never uses IEEE-754 floating-point arithmetic on monetary values.
 */
final class Money
{
    public const MAX_PAISE = 999999999999999; // 99,99,99,99,99,999.99 INR ceiling within BIGINT/DECIMAL(15,2)

    /**
     * Strictly parses monetary input (e.g. "12500", "12,500.50", "₹ 8,400.00") into integer paise.
     * Rejects negatives (unless allowNegative), invalid characters, scientific notation, and >2 decimals.
     */
    public static function parseToPaise(mixed $raw, bool $allowZero = true, bool $allowNegative = false): ?int
    {
        if ($raw === null) {
            return null;
        }

        if (is_int($raw)) {
            $paise = $raw * 100;
            if (!$allowNegative && $paise < 0) {
                return null;
            }
            if (!$allowZero && $paise === 0) {
                return null;
            }
            return $paise;
        }

        if (is_float($raw)) {
            // Convert finite float representation via formatted exact string check if already supplied numerically,
            // refusing unrounded sub-paise precision.
            if (!is_finite($raw)) {
                return null;
            }
            $str = rtrim(rtrim(sprintf('%.6F', $raw), '0'), '.');
            return self::parseToPaise($str, $allowZero, $allowNegative);
        }

        $s = trim((string) $raw);
        if ($s === '') {
            return null;
        }

        // Strip currency symbol, spaces, commas
        $cleaned = preg_replace('/[₹,\s]/u', '', $s);
        if ($cleaned === null || $cleaned === '') {
            return null;
        }

        if (!preg_match('/^([+-])?(\d+)(?:\.(\d+))?$/', $cleaned, $m)) {
            return null;
        }

        $sign = ($m[1] ?? '') === '-' ? -1 : 1;
        if ($sign < 0 && !$allowNegative) {
            return null;
        }

        $whole = $m[2];
        $frac = $m[3] ?? '';

        if (strlen($frac) > 2) {
            // Reject > 2 decimal places — never silently truncate
            return null;
        }

        $fracPadded = str_pad($frac, 2, '0', STR_PAD_RIGHT);
        $paiseStr = ltrim($whole, '0') . $fracPadded;
        if ($paiseStr === '' || $paiseStr === $fracPadded && (int) $whole === 0) {
            $paise = (int) $fracPadded;
        } else {
            if (strlen($paiseStr) > 15) {
                return null;
            }
            $paise = (int) $paiseStr;
        }

        $paise *= $sign;
        if (!$allowZero && $paise === 0) {
            return null;
        }
        return $paise;
    }

    public static function requirePaise(mixed $raw, string $fieldLabel = 'amount', bool $allowZero = true): int
    {
        $paise = self::parseToPaise($raw, $allowZero, false);
        if ($paise === null) {
            throw new InvalidArgumentException("Invalid monetary value for {$fieldLabel}: exact up to 2 decimal places required.");
        }
        return $paise;
    }

    /**
     * Converts integer paise to exact MySQL DECIMAL(15,2) string without float arithmetic.
     */
    public static function paiseToDecimalString(int $paise): string
    {
        $neg = $paise < 0 ? '-' : '';
        $abs = abs($paise);
        $rupees = intdiv($abs, 100);
        $rem = $abs % 100;
        return sprintf('%s%d.%02d', $neg, $rupees, $rem);
    }

    /**
     * Converts a MySQL DECIMAL(15,2) column string directly into integer paise without float arithmetic.
     */
    public static function decimalToPaise(mixed $decimal): int
    {
        if ($decimal === null || $decimal === '') {
            return 0;
        }
        $parsed = self::parseToPaise((string) $decimal, true, true);
        if ($parsed === null) {
            throw new InvalidArgumentException("Corrupt decimal money column value: " . (string) $decimal);
        }
        return $parsed;
    }
}
