package com.mahavtaar.casemanager.util

import java.math.BigDecimal

/**
 * Exact integer-paise monetary utility.
 * Never uses IEEE-754 Float/Double arithmetic on monetary amounts.
 */
object MoneyFormatter {

    /**
     * Formats integer paise into Indian Rupee grouped string (e.g., 18540050 -> "₹1,85,400.50").
     */
    fun formatPaise(paise: Long): String {
        val isNegative = paise < 0L
        val absPaise = if (isNegative) -paise else paise
        val rupees = absPaise / 100L
        val remPaise = (absPaise % 100L).toInt()
        val groupedRupees = formatIndianGrouping(rupees.toString())
        val prefix = if (isNegative) "-₹" else "₹"
        return "$prefix$groupedRupees.${remPaise.toString().padStart(2, '0')}"
    }

    /**
     * Strictly parses decimal currency input (e.g. "12500.50", "₹ 8,400") into Long paise.
     * Rejects >2 decimal places, negatives (unless allowNegative), and invalid syntax without truncation.
     */
    fun parseToPaiseOrNull(raw: String?, allowZero: Boolean = true, allowNegative: Boolean = false): Long? {
        if (raw.isNullOrBlank()) return null
        val cleaned = raw.trim().replace(Regex("[₹,\\s]"), "")
        val match = Regex("^([+-])?(\\d+)(?:\\.(\\d+))?$").matchEntire(cleaned) ?: return null
        val sign = if (match.groupValues[1] == "-") -1L else 1L
        if (sign < 0L && !allowNegative) return null

        val whole = match.groupValues[2]
        val frac = match.groupValues[3]
        if (frac.length > 2) {
            return null // Reject > 2 decimal places
        }
        val fracPadded = frac.padEnd(2, '0')
        val combined = BigDecimal("${whole}.${fracPadded}").movePointRight(2).toBigIntegerExact()
        val value = combined.longValueExact() * sign
        if (!allowZero && value == 0L) return null
        return value
    }

    private fun formatIndianGrouping(digits: String): String {
        if (digits.length <= 3) return digits
        val lastThree = digits.substring(digits.length - 3)
        val remaining = digits.substring(0, digits.length - 3)
        val sb = StringBuilder()
        var count = 0
        for (i in remaining.length - 1 downTo 0) {
            sb.append(remaining[i])
            count++
            if (count % 2 == 0 && i != 0) {
                sb.append(',')
            }
        }
        return sb.reverse().toString() + "," + lastThree
    }
}
