package com.mahavtaar.casemanager.ui.viewmodel

import com.google.common.truth.Truth.assertThat
import com.mahavtaar.casemanager.domain.model.DiscrepancyCase
import com.mahavtaar.casemanager.domain.model.PaymentItem
import com.mahavtaar.casemanager.domain.model.PaymentTotals
import com.mahavtaar.casemanager.domain.model.PaymentType
import com.mahavtaar.casemanager.domain.model.PaymentsOverview
import com.mahavtaar.casemanager.domain.model.SettlementStatus
import com.mahavtaar.casemanager.domain.usecase.LoadClientsAndExecutivesUseCase
import com.mahavtaar.casemanager.domain.usecase.ManagePaymentsAndSettlementUseCase
import io.mockk.coEvery
import io.mockk.coVerify
import io.mockk.mockk
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.test.setMain
import org.junit.After
import org.junit.Before
import org.junit.Test

@OptIn(ExperimentalCoroutinesApi::class)
class PaymentsViewModelTest {

    private val testDispatcher = StandardTestDispatcher()
    private val managePayments: ManagePaymentsAndSettlementUseCase = mockk()
    private val loadClientsAndExecutives: LoadClientsAndExecutivesUseCase = mockk()

    private val overview = PaymentsOverview(
        transactions = listOf(
            PaymentItem(
                id = 51L,
                caseId = 11L,
                clientId = 1L,
                clientName = "HDFC Retail",
                agreementId = "AGR-1011",
                customerName = "Ramesh Sharma",
                sourceReference = "UTR-51",
                amountPaise = 250000L,
                paymentType = PaymentType.DAC,
                actualPaymentAt = "2026-12-10T10:00:00Z",
                decision = "PAID",
                attributedOwnerId = 7L,
                attributedOwnerName = "Amit Verma",
                attributionStatus = "ATTRIBUTED",
                caseStatus = "Active",
                settlementStatus = SettlementStatus.PARTIALLY_PAID
            )
        ),
        totals = PaymentTotals(
            dacPaidPaise = 250000L,
            ecsPaidPaise = 120000L,
            specialPaidPaise = 80000L,
            pendingReviewCount = 1,
            unpaidCount = 0,
            reversedCount = 0,
            exceptionCount = 0,
            discrepancyCount = 1
        ),
        discrepancyCases = listOf(
            DiscrepancyCase(
                id = 12L,
                agreementId = "AGR-1012",
                customerName = "Sita Devi",
                clientName = "HDFC Retail",
                principalOutstandingPaise = 500000L,
                netPaidPaise = 100000L,
                caseStatus = "Closed Settled",
                settlementStatus = SettlementStatus.FULLY_SETTLED
            )
        )
    )

    @Before
    fun setUp() {
        Dispatchers.setMain(testDispatcher)
        coEvery { loadClientsAndExecutives.executives(any()) } returns Result.success(emptyList())
        coEvery { managePayments.overview(any(), any(), any(), any()) } returns Result.success(overview)
    }

    @After
    fun tearDown() {
        Dispatchers.resetMain()
    }

    @Test
    fun `load exposes isolated DAC ECS and SPECIAL totals plus discrepancy cases`() = runTest {
        val vm = PaymentsViewModel(managePayments, loadClientsAndExecutives)
        vm.load(clientId = 1L)
        advanceUntilIdle()

        val state = vm.uiState.value
        assertThat(state.totals.dacPaidPaise).isEqualTo(250000L)
        assertThat(state.totals.ecsPaidPaise).isEqualTo(120000L)
        assertThat(state.totals.specialPaidPaise).isEqualTo(80000L)
        assertThat(state.discrepancyCases).hasSize(1)
        assertThat(state.transactions).hasSize(1)
    }

    @Test
    fun `downgradeSettlement requires explicit reason and updates status message`() = runTest {
        coEvery {
            managePayments.downgradeSettlement(12L, "PARTIALLY_PAID", "Active", "Cheque bounced")
        } returns Result.success(Unit)

        val vm = PaymentsViewModel(managePayments, loadClientsAndExecutives)
        vm.downgradeSettlement(12L, "PARTIALLY_PAID", "Active", "Cheque bounced")
        advanceUntilIdle()

        coVerify(exactly = 1) {
            managePayments.downgradeSettlement(12L, "PARTIALLY_PAID", "Active", "Cheque bounced")
        }
        assertThat(vm.uiState.value.message).contains("PARTIALLY_PAID")
        assertThat(vm.uiState.value.error).isNull()
    }
}
