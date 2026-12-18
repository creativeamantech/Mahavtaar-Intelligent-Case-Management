package com.mahavtaar.casemanager.ui.screen

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.mahavtaar.casemanager.domain.model.TransferRequestItem
import com.mahavtaar.casemanager.domain.model.UserRole
import com.mahavtaar.casemanager.domain.model.UserSession
import com.mahavtaar.casemanager.ui.component.BadgeTone
import com.mahavtaar.casemanager.ui.component.ConfirmationActionDialog
import com.mahavtaar.casemanager.ui.component.EmptyStateCard
import com.mahavtaar.casemanager.ui.component.ErrorBannerCard
import com.mahavtaar.casemanager.ui.component.LoadingPane
import com.mahavtaar.casemanager.ui.component.StatusBadge
import com.mahavtaar.casemanager.ui.theme.Crimson600
import com.mahavtaar.casemanager.ui.theme.Slate500
import com.mahavtaar.casemanager.ui.viewmodel.ReleasesUiState
import com.mahavtaar.casemanager.ui.viewmodel.RollbackUiState
import com.mahavtaar.casemanager.ui.viewmodel.TransfersUiState
import com.mahavtaar.casemanager.util.MoneyFormatter

@Composable
fun TransfersScreen(
    user: UserSession,
    uiState: TransfersUiState,
    onRespond: (Long, String) -> Unit,
    onCancel: (Long) -> Unit,
    onApprove: (Long, String, Boolean) -> Unit,
    onRetry: () -> Unit
) {
    var pendingApprove by remember { mutableStateOf<TransferRequestItem?>(null) }

    pendingApprove?.let { tr ->
        ConfirmationActionDialog(
            title = "Approve Transfer ${tr.batchRef}",
            summary = "Transfer ${tr.cases.size} case(s) from ${tr.requestingEmployeeName} to ${tr.receivingEmployeeName} atomically.",
            confirmLabel = "Complete Transfer",
            showRemarksField = false,
            showOverrideCheckbox = true,
            onDismiss = { pendingApprove = null },
            onConfirm = { _, override ->
                onApprove(tr.id, "APPROVE", override)
                pendingApprove = null
            }
        )
    }

    Column(modifier = Modifier.fillMaxSize().padding(16.dp)) {
        Text("Case Transfers", style = MaterialTheme.typography.headlineSmall)
        if (!uiState.message.isNullOrBlank()) {
            Spacer(modifier = Modifier.height(6.dp))
            StatusBadge(uiState.message, BadgeTone.SUCCESS)
        }
        if (!uiState.error.isNullOrBlank()) {
            ErrorBannerCard(uiState.error, onRetry)
        }
        Spacer(modifier = Modifier.height(8.dp))

        if (uiState.isLoading && uiState.transfers.isEmpty()) {
            LoadingPane("Loading transfers...")
        } else if (uiState.transfers.isEmpty()) {
            EmptyStateCard("No Transfer Requests", "Employee transfer batches appear here.")
        } else {
            LazyColumn(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                items(uiState.transfers, key = { it.id }) { tr ->
                    Card(modifier = Modifier.fillMaxWidth(), colors = CardDefaults.cardColors(containerColor = Color.White)) {
                        Column(modifier = Modifier.padding(12.dp)) {
                            Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                                Text(tr.batchRef, fontWeight = FontWeight.Bold)
                                StatusBadge(tr.status)
                            }
                            Text("${tr.requestingEmployeeName} -> ${tr.receivingEmployeeName} (${tr.cases.size} cases)")
                            Text(tr.reason, style = MaterialTheme.typography.bodyMedium, color = Slate500)
                            Spacer(modifier = Modifier.height(8.dp))
                            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                if (tr.status == "PENDING_ACCEPTANCE" && (tr.receivingEmployeeId == user.id || user.role == UserRole.MANAGEMENT)) {
                                    Button(onClick = { onRespond(tr.id, "ACCEPT") }, modifier = Modifier.height(48.dp)) { Text("Accept") }
                                    OutlinedButton(onClick = { onRespond(tr.id, "REJECT") }, modifier = Modifier.height(48.dp)) { Text("Reject") }
                                }
                                if ((tr.status == "PENDING_ACCEPTANCE" || tr.status == "ACCEPTED") && (tr.requestingEmployeeId == user.id || user.role == UserRole.MANAGEMENT)) {
                                    OutlinedButton(onClick = { onCancel(tr.id) }, modifier = Modifier.height(48.dp)) { Text("Cancel") }
                                }
                                if (tr.status == "ACCEPTED" && user.role == UserRole.MANAGEMENT) {
                                    Button(onClick = { pendingApprove = tr }, modifier = Modifier.height(48.dp)) { Text("Mgmt Approve") }
                                }
                            }
                        }
                    }
                }
            }
        }
    }
}

@Composable
fun ReleasesScreen(
    role: UserRole,
    uiState: ReleasesUiState,
    onReview: (Long, String, String) -> Unit,
    onRetry: () -> Unit
) {
    Column(modifier = Modifier.fillMaxSize().padding(16.dp)) {
        Text("Release Requests", style = MaterialTheme.typography.headlineSmall)
        if (!uiState.message.isNullOrBlank()) {
            Spacer(modifier = Modifier.height(6.dp))
            StatusBadge(uiState.message, BadgeTone.SUCCESS)
        }
        if (!uiState.error.isNullOrBlank()) {
            ErrorBannerCard(uiState.error, onRetry)
        }
        Spacer(modifier = Modifier.height(8.dp))

        if (uiState.isLoading && uiState.requests.isEmpty()) {
            LoadingPane("Loading release queue...")
        } else if (uiState.requests.isEmpty()) {
            EmptyStateCard("No Release Requests", "Submitted case release requests appear here.")
        } else {
            LazyColumn(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                items(uiState.requests, key = { it.id }) { rr ->
                    Card(modifier = Modifier.fillMaxWidth(), colors = CardDefaults.cardColors(containerColor = Color.White)) {
                        Column(modifier = Modifier.padding(12.dp)) {
                            Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                                Text(rr.agreementId, fontWeight = FontWeight.Bold)
                                StatusBadge(rr.status)
                            }
                            Text("${rr.customerName} • ${MoneyFormatter.formatPaise(rr.principalOutstandingPaise)}")
                            Text("By ${rr.employeeName}: ${rr.releaseReason}", style = MaterialTheme.typography.bodyMedium, color = Slate500)
                            if (role == UserRole.MANAGEMENT && rr.status == "PENDING") {
                                Spacer(modifier = Modifier.height(8.dp))
                                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                    Button(
                                        onClick = { onReview(rr.id, "APPROVE", "Approved via Mobile") },
                                        modifier = Modifier.height(48.dp)
                                    ) { Text("Approve") }
                                    OutlinedButton(
                                        onClick = { onReview(rr.id, "REJECT", "Rejected via Mobile") },
                                        modifier = Modifier.height(48.dp)
                                    ) { Text("Reject") }
                                }
                            }
                        }
                    }
                }
            }
        }
    }
}

@Composable
fun RollbackScreen(
    role: UserRole,
    uiState: RollbackUiState,
    onCloseRollback: (Long, String) -> Unit,
    onRetry: () -> Unit
) {
    Column(modifier = Modifier.fillMaxSize().padding(16.dp)) {
        Text("Rollback Exceptions", style = MaterialTheme.typography.headlineSmall)
        if (!uiState.message.isNullOrBlank()) {
            Spacer(modifier = Modifier.height(6.dp))
            StatusBadge(uiState.message, BadgeTone.SUCCESS)
        }
        if (!uiState.error.isNullOrBlank()) {
            ErrorBannerCard(uiState.error, onRetry)
        }
        Spacer(modifier = Modifier.height(8.dp))

        if (uiState.isLoading && uiState.rollbacks.isEmpty()) {
            LoadingPane("Loading rollback cases...")
        } else if (uiState.rollbacks.isEmpty()) {
            EmptyStateCard("No Rollback Cases", "Post-settlement rollback cases appear here.")
        } else {
            LazyColumn(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                items(uiState.rollbacks, key = { it.id }) { rb ->
                    Card(modifier = Modifier.fillMaxWidth(), colors = CardDefaults.cardColors(containerColor = Color.White)) {
                        Column(modifier = Modifier.padding(12.dp)) {
                            Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                                Text(rb.agreementId, fontWeight = FontWeight.Bold)
                                StatusBadge(rb.rollbackStatus, if (rb.rollbackStatus == "CLOSED") BadgeTone.NEUTRAL else BadgeTone.DANGER)
                            }
                            Text("${rb.customerName} • POS ${MoneyFormatter.formatPaise(rb.principalOutstandingPaise)}")
                            Text("Paid: ${MoneyFormatter.formatPaise(rb.originalPaidAmountPaise)} | Reversed: ${MoneyFormatter.formatPaise(rb.reversedAmountPaise)}", color = Slate500, style = MaterialTheme.typography.bodyMedium)
                            Text("Original Owner: ${rb.originalOwnerName ?: "—"} | Rollback Exec: ${rb.rollbackOwnerName ?: "—"}", style = MaterialTheme.typography.bodyMedium)
                            if (role == UserRole.MANAGEMENT && rb.rollbackStatus != "CLOSED") {
                                Spacer(modifier = Modifier.height(8.dp))
                                Button(
                                    onClick = { onCloseRollback(rb.id, "Closed by Management") },
                                    colors = ButtonDefaults.buttonColors(containerColor = Crimson600),
                                    modifier = Modifier.height(48.dp)
                                ) {
                                    Text("Close Rollback")
                                }
                            }
                        }
                    }
                }
            }
        }
    }
}
