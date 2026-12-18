package com.mahavtaar.casemanager.domain.repository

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
import kotlinx.coroutines.flow.Flow

interface AuthRepository {
    val currentUser: Flow<UserSession?>
    suspend fun checkStatus(): Result<AuthStatus>
    suspend fun bootstrapAdmin(
        organizationName: String,
        name: String,
        email: String,
        password: String
    ): Result<UserSession>
    suspend fun login(email: String, password: String): Result<UserSession>
    suspend fun refreshSession(): Result<UserSession>
    suspend fun changePassword(currentPassword: String, newPassword: String): Result<Unit>
    suspend fun logout(): Result<Unit>
}

interface DashboardRepository {
    suspend fun getClients(): Result<List<ClientPortfolio>>
    suspend fun getExecutives(clientId: Long? = null): Result<List<ExecutiveSummary>>
    suspend fun getManagementDashboard(clientId: Long? = null): Result<ManagementDashboard>
    suspend fun getEmployeeDashboard(clientId: Long? = null): Result<EmployeeDashboard>
}

interface CaseRepository {
    fun observeCachedCases(): Flow<List<CaseItem>>
    suspend fun fetchCases(
        clientId: Long? = null,
        search: String = "",
        caseStatus: String = "",
        settlementStatus: String = ""
    ): Result<List<CaseItem>>

    suspend fun getCaseDetail(caseId: Long): Result<CaseDetail>
    suspend fun addFeedback(
        caseId: Long,
        feedbackType: String,
        contactStatus: String,
        remarks: String
    ): Result<Unit>

    suspend fun addNote(caseId: Long, noteText: String): Result<Unit>
}

interface WorkflowRepository {
    // Releases
    suspend fun getReleaseReasons(): Result<List<String>>
    suspend fun getReleases(clientId: Long? = null): Result<List<ReleaseRequestItem>>
    suspend fun createReleaseRequest(
        caseId: Long,
        reason: String,
        remarks: String,
        lastFeedback: String
    ): Result<Unit>
    suspend fun reviewReleaseRequest(
        requestId: Long,
        decision: String,
        reviewRemarks: String
    ): Result<Unit>

    // Transfers
    suspend fun getTransfers(clientId: Long? = null): Result<List<TransferRequestItem>>
    suspend fun createTransfer(
        caseIds: List<Long>,
        receivingEmployeeId: Long,
        reason: String
    ): Result<Unit>
    suspend fun respondTransfer(transferId: Long, decision: String): Result<Unit>
    suspend fun cancelTransfer(transferId: Long): Result<Unit>
    suspend fun approveTransfer(
        transferId: Long,
        decision: String,
        overrideCapacity: Boolean
    ): Result<Unit>
    suspend fun directReassign(
        caseIds: List<Long>,
        receivingEmployeeId: Long,
        reason: String,
        overrideCapacity: Boolean
    ): Result<Unit>

    // Payments & Settlements
    suspend fun getPaymentsOverview(
        clientId: Long? = null,
        paymentType: String = "",
        decision: String = "",
        search: String = ""
    ): Result<PaymentsOverview>
    suspend fun decidePayment(txId: Long, decision: String, remarks: String): Result<Unit>
    suspend fun reversePayment(txId: Long, reason: String): Result<Unit>
    suspend fun resolveAttribution(txId: Long, ownerId: Long): Result<Unit>
    suspend fun confirmSettlement(caseId: Long, remarks: String): Result<Unit>
    suspend fun downgradeSettlement(
        caseId: Long,
        targetSettlementStatus: String,
        targetCaseStatus: String?,
        reason: String
    ): Result<Unit>

    // Rollback
    suspend fun getRollbacks(clientId: Long? = null): Result<List<RollbackItem>>
    suspend fun getEligibleRollbackCases(clientId: Long? = null): Result<List<EligibleRollbackCase>>
    suspend fun assignRollback(
        caseId: Long,
        rollbackExecutiveId: Long,
        remarks: String
    ): Result<Unit>
    suspend fun closeRollback(rollbackId: Long, remarks: String): Result<Unit>
}
