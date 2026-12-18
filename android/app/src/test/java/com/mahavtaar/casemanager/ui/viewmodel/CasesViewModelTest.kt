package com.mahavtaar.casemanager.ui.viewmodel

import androidx.lifecycle.SavedStateHandle
import com.google.common.truth.Truth.assertThat
import com.mahavtaar.casemanager.domain.model.CaseDetail
import com.mahavtaar.casemanager.domain.model.CaseItem
import com.mahavtaar.casemanager.domain.model.SettlementStatus
import com.mahavtaar.casemanager.domain.usecase.GetCaseDetailUseCase
import com.mahavtaar.casemanager.domain.usecase.GetCasesUseCase
import com.mahavtaar.casemanager.domain.usecase.LogCaseFeedbackUseCase
import com.mahavtaar.casemanager.domain.usecase.ManageReleasesUseCase
import io.mockk.coEvery
import io.mockk.coVerify
import io.mockk.every
import io.mockk.mockk
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.flowOf
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.test.setMain
import org.junit.After
import org.junit.Before
import org.junit.Test

@OptIn(ExperimentalCoroutinesApi::class)
class CasesViewModelTest {

    private val testDispatcher = StandardTestDispatcher()
    private val getCasesUseCase: GetCasesUseCase = mockk()
    private val getCaseDetailUseCase: GetCaseDetailUseCase = mockk()
    private val logCaseFeedbackUseCase: LogCaseFeedbackUseCase = mockk()
    private val manageReleasesUseCase: ManageReleasesUseCase = mockk()
    private lateinit var savedStateHandle: SavedStateHandle

    private val sampleCase = CaseItem(
        id = 11L,
        clientId = 1L,
        clientName = "HDFC Retail",
        agreementId = "AGR-1011",
        customerName = "Ramesh Sharma",
        mobileNumber = "9876543210",
        city = "Jaipur",
        bucket = "B2",
        emiAmountPaise = 450000L,
        principalOutstandingPaise = 8500000L,
        foreclosureAmountPaise = 9100000L,
        currentOwnerId = 7L,
        currentOwnerName = "Amit Verma",
        caseStatus = "Active",
        settlementStatus = SettlementStatus.PARTIALLY_PAID,
        isLocked = false,
        settlementDiscrepancyFlag = false,
        caseAgeDays = 14,
        lastFeedback = null,
        lastContactAt = null,
        dacPaidPaise = 2000000L,
        ecsPaidPaise = 0L,
        specialPaidPaise = 0L
    )

    @Before
    fun setUp() {
        Dispatchers.setMain(testDispatcher)
        savedStateHandle = SavedStateHandle()
        every { getCasesUseCase.observeCached() } returns flowOf(emptyList())
    }

    @After
    fun tearDown() {
        Dispatchers.resetMain()
    }

    @Test
    fun `updateFilters persists SavedStateHandle keys and loads matching cases`() = runTest {
        coEvery {
            getCasesUseCase.refresh(clientId = 1L, search = "AGR-1011", settlementStatus = "PARTIALLY_PAID")
        } returns Result.success(listOf(sampleCase))

        val vm = CasesViewModel(
            savedStateHandle = savedStateHandle,
            getCasesUseCase = getCasesUseCase,
            getCaseDetailUseCase = getCaseDetailUseCase,
            logCaseFeedbackUseCase = logCaseFeedbackUseCase,
            manageReleasesUseCase = manageReleasesUseCase
        )

        vm.updateFilters(search = "AGR-1011", settlementFilter = "PARTIALLY_PAID", clientId = 1L)
        advanceUntilIdle()

        assertThat(savedStateHandle.get<String>("searchQuery")).isEqualTo("AGR-1011")
        assertThat(savedStateHandle.get<String>("settlementFilter")).isEqualTo("PARTIALLY_PAID")
        assertThat(vm.uiState.value.cases).containsExactly(sampleCase)
        assertThat(vm.uiState.value.error).isNull()
    }

    @Test
    fun `addFeedback records feedback and refreshes case detail`() = runTest {
        val detail = CaseDetail(
            caseItem = sampleCase,
            feedback = emptyList(),
            notes = emptyList(),
            ownership = emptyList(),
            payments = emptyList()
        )
        coEvery { manageReleasesUseCase.reasons() } returns Result.success(listOf("Customer Shifted"))
        coEvery { getCaseDetailUseCase(11L) } returns Result.success(detail)
        coEvery {
            logCaseFeedbackUseCase.feedback(11L, "Call", "Contacted", "Promised tomorrow")
        } returns Result.success(Unit)

        val vm = CasesViewModel(
            savedStateHandle = savedStateHandle,
            getCasesUseCase = getCasesUseCase,
            getCaseDetailUseCase = getCaseDetailUseCase,
            logCaseFeedbackUseCase = logCaseFeedbackUseCase,
            manageReleasesUseCase = manageReleasesUseCase
        )

        vm.addFeedback(11L, "Call", "Contacted", "Promised tomorrow")
        advanceUntilIdle()

        coVerify(exactly = 1) {
            logCaseFeedbackUseCase.feedback(11L, "Call", "Contacted", "Promised tomorrow")
        }
        assertThat(vm.uiState.value.selectedDetail).isEqualTo(detail)
        assertThat(vm.uiState.value.releaseReasons).containsExactly("Customer Shifted")
    }
}
