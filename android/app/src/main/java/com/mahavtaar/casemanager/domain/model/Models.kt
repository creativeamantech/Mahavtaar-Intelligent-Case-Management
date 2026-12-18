package com.mahavtaar.casemanager.domain.model

enum class UserRole(val code: String) {
    MANAGEMENT("MANAGEMENT"),
    EMPLOYEE("EMPLOYEE");

    companion object {
        fun fromCode(code: String?): UserRole =
            if (code.equals("MANAGEMENT", ignoreCase = true)) MANAGEMENT else EMPLOYEE
    }
}

enum class SettlementStatus(val code: String, val label: String) {
    UNPAID("UNPAID", "Unpaid"),
    PARTIALLY_PAID("PARTIALLY_PAID", "Partially Paid"),
    PENDING_SETTLEMENT_REVIEW("PENDING_SETTLEMENT_REVIEW", "Pending Settlement Review"),
    FULLY_SETTLED("FULLY_SETTLED", "Fully Settled");

    companion object {
        fun fromCode(code: String?): SettlementStatus =
            entries.firstOrNull { it.code.equals(code, ignoreCase = true) } ?: UNPAID
    }
}

enum class PaymentType(val code: String) {
    DAC("DAC"),
    ECS("ECS"),
    SPECIAL("SPECIAL");

    companion object {
        fun fromCode(code: String?): PaymentType =
            entries.firstOrNull { it.code.equals(code, ignoreCase = true) } ?: DAC
    }
}

data class UserSession(
    val id: Long,
    val organizationId: Long,
    val organizationName: String,
    val name: String,
    val email: String,
    val role: UserRole,
    val mobileNumber: String?,
    val city: String?
)

data class AuthStatus(
    val initialized: Boolean,
    val isDemo: Boolean
)

data class ClientPortfolio(
    val id: Long,
    val name: String,
    val code: String,
    val isActive: Boolean
)

data class ExecutiveSummary(
    val id: Long,
    val name: String,
    val email: String,
    val city: String?,
    val activeCases: Int,
    val activePosPaise: Long,
    val maxActiveCases: Int,
    val maxActivePosPaise: Long
)

data class DashboardBreakdownRow(
    val label: String,
    val executiveId: Long?,
    val totalCases: Int,
    val totalPosPaise: Long,
    val paidCases: Int,
    val paidPosPaise: Long,
    val partiallyPaidCases: Int,
    val unpaidCases: Int,
    val pendingReviewCases: Int
)

data class ManagementDashboard(
    val totalCases: Int,
    val totalPosPaise: Long,
    val assignedCases: Int,
    val assignedPosPaise: Long,
    val unassignedCases: Int,
    val unassignedPosPaise: Long,
    val fullySettledCases: Int,
    val fullySettledPosPaise: Long,
    val partiallyPaidCases: Int,
    val partiallyPaidPosPaise: Long,
    val unpaidCases: Int,
    val unpaidPosPaise: Long,
    val pendingSettlementReviewCases: Int,
    val discrepancyCasesCount: Int,
    val readyToAssignCases: Int,
    val releaseRequestsCount: Int,
    val rollbackCases: Int,
    val restrictedCases: Int,
    val totalDacPaise: Long,
    val totalEcsPaise: Long,
    val totalSpecialPaise: Long,
    val pendingPaymentDecisionsCount: Int,
    val unattributedPaymentsCount: Int,
    val activeClients: Int,
    val activeExecutives: Int,
    val hierarchyLevel: String,
    val breakdownRows: List<DashboardBreakdownRow>
)

data class EmployeeBucketSlice(
    val bucket: String,
    val caseCount: Int,
    val posPaise: Long
)

data class EmployeeDashboard(
    val myActiveCases: Int,
    val myActivePosPaise: Long,
    val myDacCollectionPaise: Long,
    val myEcsPaise: Long,
    val mySpecialPaise: Long,
    val myPendingReleaseRequests: Int,
    val myIncomingTransferRequests: Int,
    val myRollbackCases: Int,
    val bucketBreakdown: List<EmployeeBucketSlice>,
    val recentPayments: List<PaymentItem>
)

data class CaseItem(
    val id: Long,
    val clientId: Long,
    val clientName: String,
    val agreementId: String,
    val customerName: String,
    val mobileNumber: String?,
    val city: String?,
    val bucket: String?,
    val emiAmountPaise: Long,
    val principalOutstandingPaise: Long,
    val foreclosureAmountPaise: Long,
    val currentOwnerId: Long?,
    val currentOwnerName: String?,
    val caseStatus: String,
    val settlementStatus: SettlementStatus,
    val isLocked: Boolean,
    val settlementDiscrepancyFlag: Boolean,
    val caseAgeDays: Int,
    val lastFeedback: String?,
    val lastContactAt: String?,
    val dacPaidPaise: Long,
    val ecsPaidPaise: Long,
    val specialPaidPaise: Long
)

data class OwnershipPeriod(
    val id: Long,
    val ownerId: Long,
    val ownerName: String?,
    val assignedAt: String,
    val releasedAt: String?,
    val assignmentType: String,
    val assignedByName: String?,
    val transferReference: String?,
    val releaseReference: String?
)

data class CaseFeedbackItem(
    val id: Long,
    val authorName: String?,
    val feedbackType: String,
    val contactStatus: String?,
    val remarks: String,
    val nextFollowUpAt: String?,
    val createdAt: String
)

data class CaseNoteItem(
    val id: Long,
    val authorName: String?,
    val noteText: String,
    val createdAt: String
)

data class CaseDetail(
    val caseItem: CaseItem,
    val feedback: List<CaseFeedbackItem>,
    val notes: List<CaseNoteItem>,
    val ownership: List<OwnershipPeriod>,
    val payments: List<PaymentItem>
)

data class PaymentItem(
    val id: Long,
    val caseId: Long,
    val clientId: Long,
    val clientName: String?,
    val agreementId: String,
    val customerName: String?,
    val sourceReference: String,
    val amountPaise: Long,
    val paymentType: PaymentType,
    val actualPaymentAt: String,
    val decision: String,
    val attributedOwnerId: Long?,
    val attributedOwnerName: String?,
    val attributionStatus: String,
    val caseStatus: String?,
    val settlementStatus: SettlementStatus?
)

data class PaymentTotals(
    val dacPaidPaise: Long,
    val ecsPaidPaise: Long,
    val specialPaidPaise: Long,
    val pendingReviewCount: Int,
    val unpaidCount: Int,
    val reversedCount: Int,
    val exceptionCount: Int,
    val discrepancyCount: Int
)

data class DiscrepancyCase(
    val id: Long,
    val agreementId: String,
    val customerName: String,
    val clientName: String,
    val principalOutstandingPaise: Long,
    val netPaidPaise: Long,
    val caseStatus: String,
    val settlementStatus: SettlementStatus
)

data class PaymentsOverview(
    val transactions: List<PaymentItem>,
    val totals: PaymentTotals,
    val discrepancyCases: List<DiscrepancyCase>
)

data class ReleaseRequestItem(
    val id: Long,
    val caseId: Long,
    val agreementId: String,
    val customerName: String,
    val city: String?,
    val bucket: String?,
    val principalOutstandingPaise: Long,
    val clientName: String,
    val employeeName: String,
    val releaseReason: String,
    val remarks: String,
    val lastFeedback: String,
    val status: String,
    val submittedAt: String,
    val reviewRemarks: String?
)

data class TransferCaseRef(
    val id: Long,
    val agreementId: String,
    val customerName: String,
    val city: String?,
    val bucket: String?,
    val principalOutstandingPaise: Long
)

data class TransferRequestItem(
    val id: Long,
    val batchRef: String,
    val clientId: Long,
    val clientName: String,
    val requestingEmployeeId: Long,
    val requestingEmployeeName: String,
    val receivingEmployeeId: Long,
    val receivingEmployeeName: String,
    val status: String,
    val reason: String,
    val requestedAt: String,
    val acceptedAt: String?,
    val approvedAt: String?,
    val cases: List<TransferCaseRef>
)

data class RollbackItem(
    val id: Long,
    val caseId: Long,
    val agreementId: String,
    val customerName: String,
    val clientName: String,
    val city: String?,
    val bucket: String?,
    val principalOutstandingPaise: Long,
    val originalPaidAmountPaise: Long,
    val reversedAmountPaise: Long,
    val originalPaymentTypes: String?,
    val originalOwnerName: String?,
    val rollbackOwnerName: String?,
    val rollbackStatus: String,
    val remarks: String?,
    val assignedAt: String?,
    val closedAt: String?
)

data class EligibleRollbackCase(
    val id: Long,
    val agreementId: String,
    val customerName: String,
    val clientName: String,
    val principalOutstandingPaise: Long,
    val originalOwnerName: String?
)
