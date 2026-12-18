package com.mahavtaar.casemanager.util

import java.text.SimpleDateFormat
import java.util.Locale
import java.util.TimeZone

object DateFormatter {
    private val utcZone: TimeZone = TimeZone.getTimeZone("UTC")
    private val istZone: TimeZone = TimeZone.getTimeZone("Asia/Kolkata")

    private val inputPatterns = listOf(
        "yyyy-MM-dd'T'HH:mm:ss.SSS'Z'",
        "yyyy-MM-dd'T'HH:mm:ss'Z'",
        "yyyy-MM-dd HH:mm:ss.SSS",
        "yyyy-MM-dd HH:mm:ss"
    )

    fun formatUtcIsoToIst(iso: String?): String {
        if (iso.isNullOrBlank()) return "—"
        if (iso == "OPEN" || iso == "—") return iso
        val trimmed = iso.trim()
        for (pattern in inputPatterns) {
            try {
                val parser = SimpleDateFormat(pattern, Locale.US).apply {
                    timeZone = utcZone
                    isLenient = false
                }
                val parsed = parser.parse(trimmed) ?: continue
                val formatter = SimpleDateFormat("dd MMM yyyy, hh:mm a 'IST'", Locale.ENGLISH).apply {
                    timeZone = istZone
                }
                return formatter.format(parsed)
            } catch (_: Exception) {
                // Try next pattern
            }
        }
        return trimmed
    }
}
