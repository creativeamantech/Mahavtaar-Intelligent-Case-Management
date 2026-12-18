package com.mahavtaar.casemanager.domain.usecase

import com.mahavtaar.casemanager.domain.model.AuthStatus
import com.mahavtaar.casemanager.domain.model.CaseDetail
import com.mahavtaar.casemanager.domain.model.CaseItem
import com.mahavtaar.casemanager.domain.model.ClientPortfolio
import com.mahavtaar.casemanager.domain.model.EligibleRollbackCase
import com.mahavtaar.casemanager.domain.model.EmployeeDashboard
import com.mahavtaar.casemanager.domain.model.ExecutiveSummary
import com.mahavtaar.casemanager.domain.model.ManagementDashboard
import com.mahavtaar.casemanager.domain.model.PaymentsOverview
import com.mahavtaar.casemanager.domain.model.ReleaseRequestItem
import com.mahavtaar.casemanager.domain.model.RollbackItem
import com.mahavtaar.casemanager.domain.model.TransferRequestItem
import com.mahavtaar.casemanager.domain.model.UserSession
import com.mahavtaar.casemanager.domain.repository.AuthRepository
import com.mahavtaar.casemanager.domain.repository.CaseRepository
import com.mahavtaar.casemanager.domain.repository.DashboardRepository
import com.mahavtaar.casemanager.domain.repository.WorkflowRepository
import kotlinx.coroutines.flow.Flow
import javax.inject.Inject

class ObserveCurrentUserUseCase @Inject constructor(
    private val authRepository: AuthRepository
) {
    operator fun invoke(): Flow<UserSession?> = authRepository.currentUser
}

class CheckAuthStatusUseCase @Inject constructor(
    private val authRepository: AuthRepository
) {
    suspend operator fun invoke(): Result<AuthStatus> = authRepository.checkStatus()
}

class LoginUseCase @Inject constructor(
    private val authRepository: AuthRepository
) {
    suspend operator fun invoke(email: String, password: String): Result<UserSession> {
        if (email.isBlank() || password.isBlank()) {
            return Result.failure(IllegalArgumentException("Email and password are required."))
        }
        return authRepository.login(email.trim(), password)
    }
}

class BootstrapAdminUseCase @Inject constructor(
    private val authRepository: AuthRepository
) {
    suspend operator fun invoke(
        orgName: String,
        name: String,
        email: String,
        password: String
    ): Result<UserSession> {
        if (orgName.isBlank() || name.isBlank() || email.isBlank() || password.length < 10) {
            return Result.failure(IllegalArgumentException("All fields and a 10+ character password are required."))
        }
        return authRepository.bootstrapAdmin(orgName.trim(), name.trim(), email.trim(), password)
    }
}

class ChangePasswordUseCase @Inject constructor(
    private val authRepository: AuthRepository
) {
    suspend operator fun invoke(currentPassword: String, newPassword: String): Result<Unit> {
        if (currentPassword.isBlank() || newPassword.length < 8) {
            return Result.failure(IllegalArgumentException("Current password and 8+ character new password are required."))
        }
        return authRepository.changePassword(currentPassword, newPassword)
    }
}

class LogoutUseCase @Inject constructor(
    private val authRepository: AuthRepository
) {
    suspend operator fun invoke(): Result<Unit> = authRepository.logout()
}

class LoadClientsAndExecutivesUseCase @Inject constructor(
    private val dashboardRepository: DashboardRepository
) {
    suspend fun clients(): Result<List<ClientPortfolio>> = dashboardRepository.getClients()
    suspend fun executives(clientId: Long? = null): Result<List<ExecutiveSummary>> =
        dashboardRepository.getExecutives(clientId)
}

class LoadManagementDashboardUseCase @Inject constructor(
    private val dashboardRepository: DashboardRepository
) {
    suspend operator fun invoke(clientId: Long? = null): Result<ManagementDashboard> =
        dashboardRepository.getManagementDashboard(clientId)
}

class LoadEmployeeDashboardUseCase @Inject constructor(
    private val dashboardRepository: DashboardRepository
) {
    suspend operator fun invoke(clientId: Long? = null): Result<EmployeeDashboard> =
        dashboardRepository.getEmployeeDashboard(clientId)
}

class GetCasesUseCase @Inject constructor(
    private val caseRepository: CaseRepository
) {
    fun observeCached(): Flow<List<CaseItem>> = caseRepository.observeCachedCases()
    suspend fun refresh(
        clientId: Long? = null,
        search: String = "",
        caseStatus: String = "",
        settlementStatus: String = ""
    ): Result<List<CaseItem>> = caseRepository.fetchCases(clientId, search, caseStatus, settlementStatus)
}

class GetCaseDetailUseCase @Inject constructor(
    private val caseRepository: CaseRepository
) {
    suspend operator fun invoke(caseId: Long): Result<CaseDetail> = caseRepository.getCaseDetail(caseId)
}

class LogCaseFeedbackUseCase @Inject constructor(
    private val caseRepository: CaseRepository
) {
    suspend fun feedback(
        caseId: Long,
        feedbackType: String,
        contactStatus: String,
        remarks: String
    ): Result<Unit> {
        if (remarks.isBlank()) {
            return Result.failure(IllegalArgumentException("Remarks are required."))
        }
        return caseRepository.addFeedback(caseId, feedbackType, contactStatus, remarks.trim())
    }

    suspend fun note(caseId: Long, noteText: String): Result<Unit> {
        if (noteText.isBlank()) {
            return Result.failure(IllegalArgumentException("Note text is required."))
        }
        return caseRepository.addNote(caseId, noteText.trim())
    }
}

class ManageReleasesUseCase @Inject constructor(
    private val workflowRepository: WorkflowRepository
) {
    suspend fun reasons(): Result<List<String>> = workflowRepository.getReleaseReasons()
    suspend fun list(clientId: Long? = null): Result<List<ReleaseRequestItem>> =
        workflowRepository.getReleases(clientId)

    suspend fun create(
        caseId: Long,
        reason: String,
        remarks: String,
        lastFeedback: String
    ): Result<Unit> = workflowRepository.createReleaseRequest(caseId, reason, remarks, lastFeedback)

    suspend fun review(requestId: Long, decision: String, reviewRemarks: String): Result<Unit> =
        workflowRepository.reviewReleaseRequest(requestId, decision, reviewRemarks)
}

class ManageTransfersUseCase @Inject constructor(
    private val workflowRepository: WorkflowRepository
) {
    suspend fun list(clientId: Long? = null): Result<List<TransferRequestItem>> =
        workflowRepository.getTransfers(clientId)

    suspend fun create(caseIds: List<Long>, receivingEmployeeId: Long, reason: String): Result<Unit> =
        workflowRepository.createTransfer(caseIds, receivingEmployeeId, reason)

    suspend fun respond(transferId: Long, decision: String): Result<Unit> =
        workflowRepository.respondTransfer(transferId, decision)

    suspend fun cancel(transferId: Long): Result<Unit> =
        workflowRepository.cancelTransfer(transferId)

    suspend fun approve(transferId: Long, decision: String, overrideCapacity: Boolean): Result<Unit> =
        workflowRepository.approveTransfer(transferId, decision, overrideCapacity)

    suspend fun directReassign(
        caseIds: List<Long>,
        receivingEmployeeId: Long,
        reason: String,
        overrideCapacity: Boolean
    ): Result<Unit> = workflowRepository.directReassign(caseIds, receivingEmployeeId, reason, overrideCapacity)
}

class ManagePaymentsAndSettlementUseCase @Inject constructor(
    private val workflowRepository: WorkflowRepository
) {
    suspend fun overview(
        clientId: Long? = null,
        paymentType: String = "",
        decision: String = "",
        search: String = ""
    ): Result<PaymentsOverview> = workflowRepository.getPaymentsOverview(clientId, paymentType, decision, search)

    suspend fun decide(txId: Long, decision: String, remarks: String): Result<Unit> =
        workflowRepository.decidePayment(txId, decision, remarks)

    suspend fun reverse(txId: Long, reason: String): Result<Unit> {
        if (reason.isBlank()) return Result.failure(IllegalArgumentException("Reversal reason is mandatory."))
        return workflowRepository.reversePayment(txId, reason.trim())
    }

    suspend fun resolveAttribution(txId: Long, ownerId: Long): Result<Unit> =
        workflowRepository.resolveAttribution(txId, ownerId)

    suspend fun confirmSettlement(caseId: Long, remarks: String): Result<Unit> =
        workflowRepository.confirmSettlement(caseId, remarks)

    suspend fun downgradeSettlement(
        caseId: Long,
        targetSettlementStatus: String,
        targetCaseStatus: String?,
        reason: String
    ): Result<Unit> {
        if (reason.isBlank()) return Result.failure(IllegalArgumentException("Downgrade reason is mandatory."))
        return workflowRepository.downgradeSettlement(caseId, targetSettlementStatus, targetCaseStatus, reason.trim())
    }
}

class ManageRollbackUseCase @Inject constructor(
    private val workflowRepository: WorkflowRepository
) {
    suspend fun list(clientId: Long? = null): Result<List<RollbackItem>> =
        workflowRepository.getRollbacks(clientId)

    suspend fun eligibleCases(clientId: Long? = null): Result<List<EligibleRollbackCase>> =
        workflowRepository.getEligibleRollbackCases(clientId)

    suspend fun assign(caseId: Long, rollbackExecutiveId: Long, remarks: String): Result<Unit> {
        if (remarks.isBlank()) return Result.failure(IllegalArgumentException("Rollback remarks are mandatory."))
        return workflowRepository.assignRollback(caseId, rollbackExecutiveId, remarks.trim())
    }

    suspend fun close(rollbackId: Long, remarks: String): Result<Unit> =
        workflowRepository.closeRollback(rollbackId, remarks)
}
