package com.mahavtaar.casemanager.ui.viewmodel

import androidx.lifecycle.SavedStateHandle
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.mahavtaar.casemanager.domain.model.ClientPortfolio
import com.mahavtaar.casemanager.domain.model.EmployeeDashboard
import com.mahavtaar.casemanager.domain.model.ManagementDashboard
import com.mahavtaar.casemanager.domain.model.UserRole
import com.mahavtaar.casemanager.domain.usecase.LoadClientsAndExecutivesUseCase
import com.mahavtaar.casemanager.domain.usecase.LoadEmployeeDashboardUseCase
import com.mahavtaar.casemanager.domain.usecase.LoadManagementDashboardUseCase
import dagger.hilt.android.lifecycle.HiltViewModel
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import javax.inject.Inject

data class DashboardUiState(
    val isLoading: Boolean = false,
    val clients: List<ClientPortfolio> = emptyList(),
    val selectedClientId: Long? = null,
    val management: ManagementDashboard? = null,
    val employee: EmployeeDashboard? = null,
    val error: String? = null
)

@HiltViewModel
class DashboardViewModel @Inject constructor(
    private val savedStateHandle: SavedStateHandle,
    private val loadClientsAndExecutives: LoadClientsAndExecutivesUseCase,
    private val loadManagementDashboard: LoadManagementDashboardUseCase,
    private val loadEmployeeDashboard: LoadEmployeeDashboardUseCase
) : ViewModel() {

    private val _uiState = MutableStateFlow(
        DashboardUiState(selectedClientId = savedStateHandle.get<Long>("selectedClientId"))
    )
    val uiState: StateFlow<DashboardUiState> = _uiState.asStateFlow()

    fun load(role: UserRole, clientId: Long? = _uiState.value.selectedClientId) {
        savedStateHandle["selectedClientId"] = clientId
        viewModelScope.launch {
            _uiState.update { it.copy(isLoading = true, selectedClientId = clientId, error = null) }
            val clientsRes = loadClientsAndExecutives.clients()
            val dashRes = if (role == UserRole.MANAGEMENT) {
                loadManagementDashboard(clientId).map { it to null }
            } else {
                loadEmployeeDashboard(clientId).map { null to it }
            }

            dashRes
                .onSuccess { (mgmt, emp) ->
                    _uiState.update {
                        it.copy(
                            isLoading = false,
                            clients = clientsRes.getOrElse { it.clients },
                            management = mgmt,
                            employee = emp,
                            error = null
                        )
                    }
                }
                .onFailure { err ->
                    _uiState.update {
                        it.copy(
                            isLoading = false,
                            clients = clientsRes.getOrElse { it.clients },
                            error = err.message ?: "Failed to load dashboard."
                        )
                    }
                }
        }
    }
}
