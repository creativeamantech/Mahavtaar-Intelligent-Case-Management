package com.mahavtaar.casemanager.ui.viewmodel

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.mahavtaar.casemanager.domain.model.DiscrepancyCase
import com.mahavtaar.casemanager.domain.model.ExecutiveSummary
import com.mahavtaar.casemanager.domain.model.PaymentItem
import com.mahavtaar.casemanager.domain.model.PaymentTotals
import com.mahavtaar.casemanager.domain.usecase.LoadClientsAndExecutivesUseCase
import com.mahavtaar.casemanager.domain.usecase.ManagePaymentsAndSettlementUseCase
import dagger.hilt.android.lifecycle.HiltViewModel
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import javax.inject.Inject

data class PaymentsUiState(
    val isLoading: Boolean = false,
    val selectedTypeFilter: String = "",
    val totals: PaymentTotals = PaymentTotals(0L, 0L, 0L, 0, 0, 0, 0, 0),
    val transactions: List<PaymentItem> = emptyList(),
    val discrepancyCases: List<DiscrepancyCase> = emptyList(),
    val executives: List<ExecutiveSummary> = emptyList(),
    val message: String? = null,
    val error: String? = null
)

@HiltViewModel
class PaymentsViewModel @Inject constructor(
    private val managePayments: ManagePaymentsAndSettlementUseCase,
    private val loadClientsAndExecutives: LoadClientsAndExecutivesUseCase
) : ViewModel() {

    private val _uiState = MutableStateFlow(PaymentsUiState())
    val uiState: StateFlow<PaymentsUiState> = _uiState.asStateFlow()

    fun load(clientId: Long? = null, paymentType: String = _uiState.value.selectedTypeFilter) {
        viewModelScope.launch {
            _uiState.update { it.copy(isLoading = true, selectedTypeFilter = paymentType, error = null) }
            val execs = loadClientsAndExecutives.executives(clientId).getOrDefault(emptyList())
            managePayments.overview(clientId = clientId, paymentType = paymentType)
                .onSuccess { ov ->
                    _uiState.update {
                        it.copy(
                            isLoading = false,
                            totals = ov.totals,
                            transactions = ov.transactions,
                            discrepancyCases = ov.discrepancyCases,
                            executives = execs,
                            error = null
                        )
                    }
                }
                .onFailure { err ->
                    _uiState.update { it.copy(isLoading = false, error = err.message ?: "Failed to load payments.") }
                }
        }
    }

    fun decide(txId: Long, decision: String, remarks: String) {
        viewModelScope.launch {
            managePayments.decide(txId, decision, remarks)
                .onSuccess {
                    _uiState.update { it.copy(message = "Payment marked $decision cleanly.") }
                    load()
                }
                .onFailure { err -> _uiState.update { it.copy(error = err.message) } }
        }
    }

    fun reverse(txId: Long, reason: String) {
        viewModelScope.launch {
            managePayments.reverse(txId, reason)
                .onSuccess {
                    _uiState.update { it.copy(message = "Reversal event recorded.") }
                    load()
                }
                .onFailure { err -> _uiState.update { it.copy(error = err.message) } }
        }
    }

    fun resolveAttribution(txId: Long, ownerId: Long) {
        viewModelScope.launch {
            managePayments.resolveAttribution(txId, ownerId)
                .onSuccess {
                    _uiState.update { it.copy(message = "Attribution resolved.") }
                    load()
                }
                .onFailure { err -> _uiState.update { it.copy(error = err.message) } }
        }
    }

    fun confirmSettlement(caseId: Long, remarks: String) {
        viewModelScope.launch {
            managePayments.confirmSettlement(caseId, remarks)
                .onSuccess {
                    _uiState.update { it.copy(message = "Case confirmed as FULLY_SETTLED / Closed Settled.") }
                    load()
                }
                .onFailure { err -> _uiState.update { it.copy(error = err.message) } }
        }
    }

    fun downgradeSettlement(
        caseId: Long,
        targetSettlementStatus: String,
        targetCaseStatus: String?,
        reason: String
    ) {
        viewModelScope.launch {
            managePayments.downgradeSettlement(caseId, targetSettlementStatus, targetCaseStatus, reason)
                .onSuccess {
                    _uiState.update { it.copy(message = "Settlement explicitly downgraded to $targetSettlementStatus.") }
                    load()
                }
                .onFailure { err -> _uiState.update { it.copy(error = err.message) } }
        }
    }

    fun clearMessage() {
        _uiState.update { it.copy(message = null, error = null) }
    }
}
