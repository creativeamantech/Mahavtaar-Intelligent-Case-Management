package com.mahavtaar.casemanager.ui.viewmodel

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.mahavtaar.casemanager.domain.model.UserSession
import com.mahavtaar.casemanager.domain.usecase.BootstrapAdminUseCase
import com.mahavtaar.casemanager.domain.usecase.ChangePasswordUseCase
import com.mahavtaar.casemanager.domain.usecase.CheckAuthStatusUseCase
import com.mahavtaar.casemanager.domain.usecase.LoginUseCase
import com.mahavtaar.casemanager.domain.usecase.LogoutUseCase
import com.mahavtaar.casemanager.domain.usecase.ObserveCurrentUserUseCase
import dagger.hilt.android.lifecycle.HiltViewModel
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import javax.inject.Inject

data class AuthUiState(
    val checkingStatus: Boolean = true,
    val initialized: Boolean = true,
    val isSubmitting: Boolean = false,
    val error: String? = null,
    val message: String? = null
)

@HiltViewModel
class AuthViewModel @Inject constructor(
    observeCurrentUser: ObserveCurrentUserUseCase,
    private val checkAuthStatus: CheckAuthStatusUseCase,
    private val loginUseCase: LoginUseCase,
    private val bootstrapAdminUseCase: BootstrapAdminUseCase,
    private val changePasswordUseCase: ChangePasswordUseCase,
    private val logoutUseCase: LogoutUseCase
) : ViewModel() {

    val currentUser: StateFlow<UserSession?> = observeCurrentUser()
        .stateIn(viewModelScope, SharingStarted.WhileSubscribed(5000), null)

    private val _uiState = MutableStateFlow(AuthUiState())
    val uiState: StateFlow<AuthUiState> = _uiState.asStateFlow()

    init {
        refreshAuthStatus()
    }

    fun refreshAuthStatus() {
        viewModelScope.launch {
            _uiState.update { it.copy(checkingStatus = true, error = null) }
            checkAuthStatus()
                .onSuccess { status ->
                    _uiState.update { it.copy(checkingStatus = false, initialized = status.initialized) }
                }
                .onFailure { err ->
                    _uiState.update {
                        it.copy(checkingStatus = false, initialized = true, error = err.message)
                    }
                }
        }
    }

    fun login(email: String, password: String) {
        viewModelScope.launch {
            _uiState.update { it.copy(isSubmitting = true, error = null, message = null) }
            loginUseCase(email, password)
                .onSuccess {
                    _uiState.update { it.copy(isSubmitting = false, error = null) }
                }
                .onFailure { err ->
                    _uiState.update { it.copy(isSubmitting = false, error = err.message ?: "Login failed.") }
                }
        }
    }

    fun bootstrapAdmin(orgName: String, name: String, email: String, password: String) {
        viewModelScope.launch {
            _uiState.update { it.copy(isSubmitting = true, error = null, message = null) }
            bootstrapAdminUseCase(orgName, name, email, password)
                .onSuccess {
                    _uiState.update { it.copy(isSubmitting = false, initialized = true, error = null) }
                }
                .onFailure { err ->
                    _uiState.update { it.copy(isSubmitting = false, error = err.message ?: "Setup failed.") }
                }
        }
    }

    fun changePassword(currentPassword: String, newPassword: String) {
        viewModelScope.launch {
            _uiState.update { it.copy(isSubmitting = true, error = null, message = null) }
            changePasswordUseCase(currentPassword, newPassword)
                .onSuccess {
                    _uiState.update {
                        it.copy(
                            isSubmitting = false,
                            message = "Password updated; all other sessions revoked."
                        )
                    }
                }
                .onFailure { err ->
                    _uiState.update { it.copy(isSubmitting = false, error = err.message) }
                }
        }
    }

    fun logout() {
        viewModelScope.launch {
            logoutUseCase()
        }
    }

    fun clearBanner() {
        _uiState.update { it.copy(error = null, message = null) }
    }
}
