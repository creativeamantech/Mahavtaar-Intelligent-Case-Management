package com.mahavtaar.casemanager.util

import com.google.common.truth.Truth.assertThat
import org.junit.Test

class MoneyFormatterTest {

    @Test
    fun `formatPaise uses exact Indian grouping and two decimals`() {
        assertThat(MoneyFormatter.formatPaise(0L)).isEqualTo("₹0.00")
        assertThat(MoneyFormatter.formatPaise(50L)).isEqualTo("₹0.50")
        assertThat(MoneyFormatter.formatPaise(18540050L)).isEqualTo("₹1,85,400.50")
        assertThat(MoneyFormatter.formatPaise(100000000L)).isEqualTo("₹10,00,000.00")
        assertThat(MoneyFormatter.formatPaise(-12550L)).isEqualTo("-₹125.50")
    }

    @Test
    fun `parseToPaiseOrNull parses valid rupee amounts into exact paise`() {
        assertThat(MoneyFormatter.parseToPaiseOrNull("12500.50")).isEqualTo(1250050L)
        assertThat(MoneyFormatter.parseToPaiseOrNull("₹ 1,85,400")).isEqualTo(18540000L)
        assertThat(MoneyFormatter.parseToPaiseOrNull("99.5")).isEqualTo(9950L)
        assertThat(MoneyFormatter.parseToPaiseOrNull("0.00", allowZero = true)).isEqualTo(0L)
    }

    @Test
    fun `parseToPaiseOrNull rejects excess precision negatives and invalid values`() {
        assertThat(MoneyFormatter.parseToPaiseOrNull("100.123")).isNull()
        assertThat(MoneyFormatter.parseToPaiseOrNull("-50.00", allowNegative = false)).isNull()
        assertThat(MoneyFormatter.parseToPaiseOrNull("-50.00", allowNegative = true)).isEqualTo(-5000L)
        assertThat(MoneyFormatter.parseToPaiseOrNull("0", allowZero = false)).isNull()
        assertThat(MoneyFormatter.parseToPaiseOrNull("1e5")).isNull()
        assertThat(MoneyFormatter.parseToPaiseOrNull("abc")).isNull()
    }
}
