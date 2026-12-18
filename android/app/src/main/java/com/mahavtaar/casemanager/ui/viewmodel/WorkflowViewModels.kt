package com.mahavtaar.casemanager.ui.viewmodel

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.mahavtaar.casemanager.domain.model.EligibleRollbackCase
import com.mahavtaar.casemanager.domain.model.ExecutiveSummary
import com.mahavtaar.casemanager.domain.model.ReleaseRequestItem
import com.mahavtaar.casemanager.domain.model.RollbackItem
import com.mahavtaar.casemanager.domain.model.TransferRequestItem
import com.mahavtaar.casemanager.domain.usecase.LoadClientsAndExecutivesUseCase
import com.mahavtaar.casemanager.domain.usecase.ManageReleasesUseCase
import com.mahavtaar.casemanager.domain.usecase.ManageRollbackUseCase
import com.mahavtaar.casemanager.domain.usecase.ManageTransfersUseCase
import dagger.hilt.android.lifecycle.HiltViewModel
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import javax.inject.Inject

data class TransfersUiState(
    val isLoading: Boolean = false,
    val transfers: List<TransferRequestItem> = emptyList(),
    val executives: List<ExecutiveSummary> = emptyList(),
    val message: String? = null,
    val error: String? = null
)

@HiltViewModel
class TransfersViewModel @Inject constructor(
    private val manageTransfers: ManageTransfersUseCase,
    private val loadClientsAndExecutives: LoadClientsAndExecutivesUseCase
) : ViewModel() {

    private val _uiState = MutableStateFlow(TransfersUiState())
    val uiState: StateFlow<TransfersUiState> = _uiState.asStateFlow()

    fun load(clientId: Long? = null) {
        viewModelScope.launch {
            _uiState.update { it.copy(isLoading = true, error = null) }
            val execs = loadClientsAndExecutives.executives(clientId).getOrDefault(emptyList())
            manageTransfers.list(clientId)
                .onSuccess { list ->
                    _uiState.update { it.copy(isLoading = false, transfers = list, executives = execs) }
                }
                .onFailure { err ->
                    _uiState.update { it.copy(isLoading = false, error = err.message) }
                }
        }
    }

    fun respond(transferId: Long, decision: String) {
        viewModelScope.launch {
            manageTransfers.respond(transferId, decision)
                .onSuccess {
                    _uiState.update { it.copy(message = "Transfer $decision recorded.") }
                    load()
                }
                .onFailure { err -> _uiState.update { it.copy(error = err.message) } }
        }
    }

    fun cancel(transferId: Long) {
        viewModelScope.launch {
            manageTransfers.cancel(transferId)
                .onSuccess {
                    _uiState.update { it.copy(message = "Transfer cancelled.") }
                    load()
                }
                .onFailure { err -> _uiState.update { it.copy(error = err.message) } }
        }
    }

    fun approve(transferId: Long, decision: String, overrideCapacity: Boolean) {
        viewModelScope.launch {
            manageTransfers.approve(transferId, decision, overrideCapacity)
                .onSuccess {
                    _uiState.update { it.copy(message = "Transfer $decision processed atomically.") }
                    load()
                }
                .onFailure { err -> _uiState.update { it.copy(error = err.message) } }
        }
    }

    fun clearMessage() {
        _uiState.update { it.copy(message = null, error = null) }
    }
}

data class ReleasesUiState(
    val isLoading: Boolean = false,
    val requests: List<ReleaseRequestItem> = emptyList(),
    val message: String? = null,
    val error: String? = null
)

@HiltViewModel
class ReleasesViewModel @Inject constructor(
    private val manageReleases: ManageReleasesUseCase
) : ViewModel() {

    private val _uiState = MutableStateFlow(ReleasesUiState())
    val uiState: StateFlow<ReleasesUiState> = _uiState.asStateFlow()

    fun load(clientId: Long? = null) {
        viewModelScope.launch {
            _uiState.update { it.copy(isLoading = true, error = null) }
            manageReleases.list(clientId)
                .onSuccess { list -> _uiState.update { it.copy(isLoading = false, requests = list) } }
                .onFailure { err -> _uiState.update { it.copy(isLoading = false, error = err.message) } }
        }
    }

    fun review(requestId: Long, decision: String, remarks: String) {
        viewModelScope.launch {
            manageReleases.review(requestId, decision, remarks)
                .onSuccess {
                    _uiState.update { it.copy(message = "Release request $decision.") }
                    load()
                }
                .onFailure { err -> _uiState.update { it.copy(error = err.message) } }
        }
    }

    fun clearMessage() {
        _uiState.update { it.copy(message = null, error = null) }
    }
}

data class RollbackUiState(
    val isLoading: Boolean = false,
    val rollbacks: List<RollbackItem> = emptyList(),
    val eligibleCases: List<EligibleRollbackCase> = emptyList(),
    val executives: List<ExecutiveSummary> = emptyList(),
    val message: String? = null,
    val error: String? = null
)

@HiltViewModel
class RollbackViewModel @Inject constructor(
    private val manageRollback: ManageRollbackUseCase,
    private val loadClientsAndExecutives: LoadClientsAndExecutivesUseCase
) : ViewModel() {

    private val _uiState = MutableStateFlow(RollbackUiState())
    val uiState: StateFlow<RollbackUiState> = _uiState.asStateFlow()

    fun load(isManagement: Boolean, clientId: Long? = null) {
        viewModelScope.launch {
            _uiState.update { it.copy(isLoading = true, error = null) }
            val eligible = if (isManagement) manageRollback.eligibleCases(clientId).getOrDefault(emptyList()) else emptyList()
            val execs = if (isManagement) loadClientsAndExecutives.executives(clientId).getOrDefault(emptyList()) else emptyList()
            manageRollback.list(clientId)
                .onSuccess { list ->
                    _uiState.update {
                        it.copy(isLoading = false, rollbacks = list, eligibleCases = eligible, executives = execs)
                    }
                }
                .onFailure { err ->
                    _uiState.update { it.copy(isLoading = false, error = err.message) }
                }
        }
    }

    fun assign(caseId: Long, rollbackExecutiveId: Long, remarks: String, isManagement: Boolean) {
        viewModelScope.launch {
            manageRollback.assign(caseId, rollbackExecutiveId, remarks)
                .onSuccess {
                    _uiState.update { it.copy(message = "Rollback assigned cleanly.") }
                    load(isManagement)
                }
                .onFailure { err -> _uiState.update { it.copy(error = err.message) } }
        }
    }

    fun close(rollbackId: Long, remarks: String, isManagement: Boolean) {
        viewModelScope.launch {
            manageRollback.close(rollbackId, remarks)
                .onSuccess {
                    _uiState.update { it.copy(message = "Rollback closed cleanly.") }
                    load(isManagement)
                }
                .onFailure { err -> _uiState.update { it.copy(error = err.message) } }
        }
    }

    fun clearMessage() {
        _uiState.update { it.copy(message = null, error = null) }
    }
}
