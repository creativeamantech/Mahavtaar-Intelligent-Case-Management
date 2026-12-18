package com.mahavtaar.casemanager.ui.screen

import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.FilterChip
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.mahavtaar.casemanager.domain.model.UserRole
import com.mahavtaar.casemanager.domain.model.UserSession
import com.mahavtaar.casemanager.ui.component.EmptyStateCard
import com.mahavtaar.casemanager.ui.component.ErrorBannerCard
import com.mahavtaar.casemanager.ui.component.KpiMetricCard
import com.mahavtaar.casemanager.ui.component.LoadingPane
import com.mahavtaar.casemanager.ui.component.StatusBadge
import com.mahavtaar.casemanager.ui.theme.Amber600
import com.mahavtaar.casemanager.ui.theme.Cobalt600
import com.mahavtaar.casemanager.ui.theme.Crimson600
import com.mahavtaar.casemanager.ui.theme.Emerald600
import com.mahavtaar.casemanager.ui.theme.Slate500
import com.mahavtaar.casemanager.ui.theme.Slate900
import com.mahavtaar.casemanager.ui.viewmodel.DashboardUiState
import com.mahavtaar.casemanager.util.DateFormatter
import com.mahavtaar.casemanager.util.MoneyFormatter

@Composable
fun DashboardScreen(
    user: UserSession,
    uiState: DashboardUiState,
    onSelectClient: (Long?) -> Unit,
    onRetry: () -> Unit
) {
    if (uiState.isLoading && uiState.management == null && uiState.employee == null) {
        LoadingPane("Loading dashboard...")
        return
    }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .verticalScroll(rememberScrollState())
            .padding(16.dp)
    ) {
        Text(
            text = "${user.organizationName} • ${user.role.code}",
            style = MaterialTheme.typography.labelMedium,
            color = Slate500
        )
        Spacer(modifier = Modifier.height(2.dp))
        Text(
            text = if (user.role == UserRole.MANAGEMENT) "Management Control Center" else "Executive Workspace",
            style = MaterialTheme.typography.headlineSmall,
            color = Slate900
        )

        if (uiState.clients.isNotEmpty()) {
            Spacer(modifier = Modifier.height(10.dp))
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .horizontalScroll(rememberScrollState()),
                horizontalArrangement = Arrangement.spacedBy(8.dp)
            ) {
                FilterChip(
                    selected = uiState.selectedClientId == null,
                    onClick = { onSelectClient(null) },
                    label = { Text("All Portfolios") }
                )
                uiState.clients.forEach { client ->
                    FilterChip(
                        selected = uiState.selectedClientId == client.id,
                        onClick = { onSelectClient(client.id) },
                        label = { Text(client.name) }
                    )
                }
            }
        }

        if (!uiState.error.isNullOrBlank()) {
            ErrorBannerCard(message = uiState.error, onRetry = onRetry)
        }

        Spacer(modifier = Modifier.height(12.dp))

        val mgmt = uiState.management
        val emp = uiState.employee

        if (user.role == UserRole.MANAGEMENT && mgmt != null) {
            Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                KpiMetricCard(
                    label = "Total Portfolio",
                    value = "${mgmt.totalCases} Cases",
                    subtitle = MoneyFormatter.formatPaise(mgmt.totalPosPaise),
                    modifier = Modifier.weight(1f)
                )
                KpiMetricCard(
                    label = "Confirmed DAC",
                    value = MoneyFormatter.formatPaise(mgmt.totalDacPaise),
                    subtitle = "ECS/Special excluded",
                    accentColor = Emerald600,
                    modifier = Modifier.weight(1f)
                )
            }
            Spacer(modifier = Modifier.height(10.dp))
            Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                KpiMetricCard(
                    label = "ECS Paid",
                    value = MoneyFormatter.formatPaise(mgmt.totalEcsPaise),
                    accentColor = Cobalt600,
                    modifier = Modifier.weight(1f)
                )
                KpiMetricCard(
                    label = "Special Paid",
                    value = MoneyFormatter.formatPaise(mgmt.totalSpecialPaise),
                    accentColor = Cobalt600,
                    modifier = Modifier.weight(1f)
                )
            }
            Spacer(modifier = Modifier.height(10.dp))
            Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                KpiMetricCard(
                    label = "Assigned / Unassigned",
                    value = "${mgmt.assignedCases} / ${mgmt.unassignedCases}",
                    subtitle = "Ready Pool: ${mgmt.readyToAssignCases}",
                    modifier = Modifier.weight(1f)
                )
                KpiMetricCard(
                    label = "FULLY_SETTLED",
                    value = "${mgmt.fullySettledCases}",
                    subtitle = "Partial: ${mgmt.partiallyPaidCases} | Unpaid: ${mgmt.unpaidCases}",
                    accentColor = Emerald600,
                    modifier = Modifier.weight(1f)
                )
            }
            Spacer(modifier = Modifier.height(10.dp))
            Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                KpiMetricCard(
                    label = "Pending Decisions",
                    value = "${mgmt.pendingPaymentDecisionsCount} Txns",
                    subtitle = "Discrepancies: ${mgmt.discrepancyCasesCount}",
                    accentColor = if (mgmt.discrepancyCasesCount > 0) Crimson600 else Amber600,
                    modifier = Modifier.weight(1f)
                )
                KpiMetricCard(
                    label = "Exceptions & Releases",
                    value = "${mgmt.releaseRequestsCount} Releases",
                    subtitle = "Rollback: ${mgmt.rollbackCases} | Unattr: ${mgmt.unattributedPaymentsCount}",
                    modifier = Modifier.weight(1f)
                )
            }

            Spacer(modifier = Modifier.height(16.dp))
            Text(
                text = "Breakdown (${mgmt.hierarchyLevel})",
                style = MaterialTheme.typography.titleMedium,
                color = Slate900
            )
            Spacer(modifier = Modifier.height(8.dp))
            if (mgmt.breakdownRows.isEmpty()) {
                EmptyStateCard("No breakdown rows", "Import master allocation cases to see distribution metrics.")
            } else {
                mgmt.breakdownRows.forEach { row ->
                    Card(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(vertical = 4.dp),
                        colors = CardDefaults.cardColors(containerColor = Color.White)
                    ) {
                        Column(modifier = Modifier.padding(12.dp)) {
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.SpaceBetween
                            ) {
                                Text(text = row.label, fontWeight = FontWeight.SemiBold)
                                Text(text = MoneyFormatter.formatPaise(row.totalPosPaise), fontWeight = FontWeight.Bold)
                            }
                            Spacer(modifier = Modifier.height(4.dp))
                            Text(
                                text = "Total: ${row.totalCases} | Settled: ${row.paidCases} | Partial: ${row.partiallyPaidCases} | Unpaid: ${row.unpaidCases}",
                                style = MaterialTheme.typography.bodyMedium,
                                color = Slate500
                            )
                        }
                    }
                }
            }
        } else if (emp != null) {
            Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                KpiMetricCard(
                    label = "My Active Cases",
                    value = "${emp.myActiveCases}",
                    subtitle = MoneyFormatter.formatPaise(emp.myActivePosPaise),
                    modifier = Modifier.weight(1f)
                )
                KpiMetricCard(
                    label = "My DAC Collection",
                    value = MoneyFormatter.formatPaise(emp.myDacCollectionPaise),
                    subtitle = "Verified PAID DAC",
                    accentColor = Emerald600,
                    modifier = Modifier.weight(1f)
                )
            }
            Spacer(modifier = Modifier.height(10.dp))
            Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                KpiMetricCard(
                    label = "ECS (Separate)",
                    value = MoneyFormatter.formatPaise(emp.myEcsPaise),
                    accentColor = Cobalt600,
                    modifier = Modifier.weight(1f)
                )
                KpiMetricCard(
                    label = "SPECIAL (Separate)",
                    value = MoneyFormatter.formatPaise(emp.mySpecialPaise),
                    accentColor = Cobalt600,
                    modifier = Modifier.weight(1f)
                )
            }
            Spacer(modifier = Modifier.height(10.dp))
            Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                KpiMetricCard(
                    label = "Transfers & Releases",
                    value = "${emp.myIncomingTransferRequests} / ${emp.myPendingReleaseRequests}",
                    subtitle = "Incoming / Pending Release",
                    modifier = Modifier.weight(1f)
                )
                KpiMetricCard(
                    label = "My Rollbacks",
                    value = "${emp.myRollbackCases}",
                    accentColor = Crimson600,
                    modifier = Modifier.weight(1f)
                )
            }

            Spacer(modifier = Modifier.height(16.dp))
            Text("Bucket Workload", style = MaterialTheme.typography.titleMedium)
            Spacer(modifier = Modifier.height(8.dp))
            if (emp.bucketBreakdown.isEmpty()) {
                EmptyStateCard("No Active Bucket Exposure", "Cases assigned to you will appear here.")
            } else {
                emp.bucketBreakdown.forEach { b ->
                    Card(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(vertical = 4.dp),
                        colors = CardDefaults.cardColors(containerColor = Color.White)
                    ) {
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(12.dp),
                            horizontalArrangement = Arrangement.SpaceBetween
                        ) {
                            Text("${b.bucket} (${b.caseCount} cases)", fontWeight = FontWeight.Medium)
                            Text(MoneyFormatter.formatPaise(b.posPaise), fontWeight = FontWeight.Bold)
                        }
                    }
                }
            }

            Spacer(modifier = Modifier.height(16.dp))
            Text("Recent Attributed Payments", style = MaterialTheme.typography.titleMedium)
            Spacer(modifier = Modifier.height(8.dp))
            if (emp.recentPayments.isEmpty()) {
                EmptyStateCard("No Attributed Payments", "Confirmed payments attributed to your ownership window appear here.")
            } else {
                emp.recentPayments.forEach { tx ->
                    Card(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(vertical = 4.dp),
                        colors = CardDefaults.cardColors(containerColor = Color.White)
                    ) {
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(12.dp),
                            horizontalArrangement = Arrangement.SpaceBetween
                        ) {
                            Column(modifier = Modifier.weight(1f)) {
                                Text("${tx.agreementId} (${tx.paymentType.code})", fontWeight = FontWeight.SemiBold)
                                Text(DateFormatter.formatUtcIsoToIst(tx.actualPaymentAt), style = MaterialTheme.typography.bodyMedium, color = Slate500)
                            }
                            Column {
                                Text(MoneyFormatter.formatPaise(tx.amountPaise), fontWeight = FontWeight.Bold)
                                StatusBadge(tx.decision)
                            }
                        }
                    }
                }
            }
        }
    }
}
