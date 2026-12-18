package com.mahavtaar.casemanager.ui.viewmodel

import androidx.lifecycle.SavedStateHandle
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.mahavtaar.casemanager.domain.model.CaseDetail
import com.mahavtaar.casemanager.domain.model.CaseItem
import com.mahavtaar.casemanager.domain.usecase.GetCaseDetailUseCase
import com.mahavtaar.casemanager.domain.usecase.GetCasesUseCase
import com.mahavtaar.casemanager.domain.usecase.LogCaseFeedbackUseCase
import com.mahavtaar.casemanager.domain.usecase.ManageReleasesUseCase
import dagger.hilt.android.lifecycle.HiltViewModel
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.launchIn
import kotlinx.coroutines.flow.onEach
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import javax.inject.Inject

data class CasesUiState(
    val isLoading: Boolean = false,
    val cases: List<CaseItem> = emptyList(),
    val searchQuery: String = "",
    val settlementFilter: String = "",
    val releaseReasons: List<String> = emptyList(),
    val detailLoading: Boolean = false,
    val selectedDetail: CaseDetail? = null,
    val actionMessage: String? = null,
    val error: String? = null
)

@HiltViewModel
class CasesViewModel @Inject constructor(
    private val savedStateHandle: SavedStateHandle,
    private val getCasesUseCase: GetCasesUseCase,
    private val getCaseDetailUseCase: GetCaseDetailUseCase,
    private val logCaseFeedbackUseCase: LogCaseFeedbackUseCase,
    private val manageReleasesUseCase: ManageReleasesUseCase
) : ViewModel() {

    private val _uiState = MutableStateFlow(
        CasesUiState(
            searchQuery = savedStateHandle["searchQuery"] ?: "",
            settlementFilter = savedStateHandle["settlementFilter"] ?: ""
        )
    )
    val uiState: StateFlow<CasesUiState> = _uiState.asStateFlow()

    init {
        getCasesUseCase.observeCached()
            .onEach { cached ->
                if (_uiState.value.cases.isEmpty() && cached.isNotEmpty()) {
                    _uiState.update { it.copy(cases = cached) }
                }
            }
            .launchIn(viewModelScope)
    }

    fun updateFilters(search: String, settlementFilter: String, clientId: Long? = null) {
        savedStateHandle["searchQuery"] = search
        savedStateHandle["settlementFilter"] = settlementFilter
        _uiState.update { it.copy(searchQuery = search, settlementFilter = settlementFilter) }
        refreshCases(clientId)
    }

    fun refreshCases(clientId: Long? = null) {
        val state = _uiState.value
        viewModelScope.launch {
            _uiState.update { it.copy(isLoading = true, error = null) }
            getCasesUseCase.refresh(
                clientId = clientId,
                search = state.searchQuery,
                settlementStatus = state.settlementFilter
            )
                .onSuccess { list ->
                    _uiState.update { it.copy(isLoading = false, cases = list, error = null) }
                }
                .onFailure { err ->
                    _uiState.update { it.copy(isLoading = false, error = err.message ?: "Failed to load cases.") }
                }
        }
    }

    fun loadCaseDetail(caseId: Long) {
        viewModelScope.launch {
            _uiState.update { it.copy(detailLoading = true, error = null, actionMessage = null) }
            val reasons = manageReleasesUseCase.reasons().getOrDefault(emptyList())
            getCaseDetailUseCase(caseId)
                .onSuccess { detail ->
                    _uiState.update {
                        it.copy(detailLoading = false, selectedDetail = detail, releaseReasons = reasons)
                    }
                }
                .onFailure { err ->
                    _uiState.update { it.copy(detailLoading = false, error = err.message) }
                }
        }
    }

    fun addFeedback(caseId: Long, feedbackType: String, contactStatus: String, remarks: String) {
        viewModelScope.launch {
            _uiState.update { it.copy(detailLoading = true, error = null) }
            logCaseFeedbackUseCase.feedback(caseId, feedbackType, contactStatus, remarks)
                .onSuccess {
                    _uiState.update { it.copy(actionMessage = "Feedback recorded cleanly.") }
                    loadCaseDetail(caseId)
                }
                .onFailure { err ->
                    _uiState.update { it.copy(detailLoading = false, error = err.message) }
                }
        }
    }

    fun addNote(caseId: Long, noteText: String) {
        viewModelScope.launch {
            _uiState.update { it.copy(detailLoading = true, error = null) }
            logCaseFeedbackUseCase.note(caseId, noteText)
                .onSuccess {
                    _uiState.update { it.copy(actionMessage = "Note saved cleanly.") }
                    loadCaseDetail(caseId)
                }
                .onFailure { err ->
                    _uiState.update { it.copy(detailLoading = false, error = err.message) }
                }
        }
    }

    fun submitReleaseRequest(caseId: Long, reason: String, remarks: String, lastFeedback: String) {
        viewModelScope.launch {
            _uiState.update { it.copy(detailLoading = true, error = null) }
            manageReleasesUseCase.create(caseId, reason, remarks, lastFeedback)
                .onSuccess {
                    _uiState.update { it.copy(actionMessage = "Release request submitted for Management approval.") }
                    loadCaseDetail(caseId)
                }
                .onFailure { err ->
                    _uiState.update { it.copy(detailLoading = false, error = err.message) }
                }
        }
    }

    fun clearMessage() {
        _uiState.update { it.copy(actionMessage = null, error = null) }
    }
}
