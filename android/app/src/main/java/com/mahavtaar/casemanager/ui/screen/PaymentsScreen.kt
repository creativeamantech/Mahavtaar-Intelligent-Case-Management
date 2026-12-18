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
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.FilterChip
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
import com.mahavtaar.casemanager.domain.model.DiscrepancyCase
import com.mahavtaar.casemanager.domain.model.PaymentItem
import com.mahavtaar.casemanager.domain.model.UserRole
import com.mahavtaar.casemanager.ui.component.BadgeTone
import com.mahavtaar.casemanager.ui.component.ConfirmationActionDialog
import com.mahavtaar.casemanager.ui.component.EmptyStateCard
import com.mahavtaar.casemanager.ui.component.ErrorBannerCard
import com.mahavtaar.casemanager.ui.component.KpiMetricCard
import com.mahavtaar.casemanager.ui.component.LoadingPane
import com.mahavtaar.casemanager.ui.component.SettlementBadge
import com.mahavtaar.casemanager.ui.component.StatusBadge
import com.mahavtaar.casemanager.ui.theme.Cobalt600
import com.mahavtaar.casemanager.ui.theme.Crimson100
import com.mahavtaar.casemanager.ui.theme.Crimson600
import com.mahavtaar.casemanager.ui.theme.Emerald600
import com.mahavtaar.casemanager.ui.theme.Slate500
import com.mahavtaar.casemanager.ui.theme.Slate900
import com.mahavtaar.casemanager.ui.viewmodel.PaymentsUiState
import com.mahavtaar.casemanager.util.DateFormatter
import com.mahavtaar.casemanager.util.MoneyFormatter

@Composable
fun PaymentsScreen(
    role: UserRole,
    uiState: PaymentsUiState,
    onFilterType: (String) -> Unit,
    onDecide: (txId: Long, decision: String, remarks: String) -> Unit,
    onReverse: (txId: Long, reason: String) -> Unit,
    onConfirmSettlement: (caseId: Long, remarks: String) -> Unit,
    onDowngradeSettlement: (caseId: Long, targetSettlementStatus: String, reason: String) -> Unit,
    onRetry: () -> Unit
) {
    var pendingDecision by remember { mutableStateOf<Pair<PaymentItem, String>?>(null) }
    var pendingReverse by remember { mutableStateOf<PaymentItem?>(null) }
    var pendingSettle by remember { mutableStateOf<PaymentItem?>(null) }
    var pendingDowngrade by remember { mutableStateOf<DiscrepancyCase?>(null) }

    pendingDecision?.let { (tx, decision) ->
        ConfirmationActionDialog(
            title = "Confirm Payment $decision",
            summary = "Mark ${tx.sourceReference} (${MoneyFormatter.formatPaise(tx.amountPaise)} • ${tx.paymentType.code}) as $decision?",
            confirmLabel = "Mark $decision",
            isDanger = decision == "UNPAID",
            onDismiss = { pendingDecision = null },
            onConfirm = { remarks, _ ->
                onDecide(tx.id, decision, remarks)
                pendingDecision = null
            }
        )
    }

    pendingReverse?.let { tx ->
        ConfirmationActionDialog(
            title = "Record Financial Reversal",
            summary = "Create reversal event for ${tx.sourceReference} (${MoneyFormatter.formatPaise(tx.amountPaise)}). Original transaction stays immutable.",
            confirmLabel = "Record Reversal",
            isDanger = true,
            requireReason = true,
            onDismiss = { pendingReverse = null },
            onConfirm = { reason, _ ->
                onReverse(tx.id, reason)
                pendingReverse = null
            }
        )
    }

    pendingSettle?.let { tx ->
        ConfirmationActionDialog(
            title = "Confirm Full Settlement",
            summary = "Confirm ${tx.agreementId} as FULLY_SETTLED / Closed Settled? Partial payments never auto-settle.",
            confirmLabel = "Confirm Settled",
            onDismiss = { pendingSettle = null },
            onConfirm = { remarks, _ ->
                onConfirmSettlement(tx.caseId, remarks)
                pendingSettle = null
            }
        )
    }

    pendingDowngrade?.let { dc ->
        ConfirmationActionDialog(
            title = "Confirm Settlement Downgrade",
            summary = "Downgrade flagged case ${dc.agreementId} from FULLY_SETTLED to ${if (dc.netPaidPaise > 0) "PARTIALLY_PAID" else "UNPAID"} and reopen workload?",
            confirmLabel = "Confirm Downgrade",
            isDanger = true,
            requireReason = true,
            onDismiss = { pendingDowngrade = null },
            onConfirm = { reason, _ ->
                val target = if (dc.netPaidPaise > 0L) "PARTIALLY_PAID" else "UNPAID"
                onDowngradeSettlement(dc.id, target, reason)
                pendingDowngrade = null
            }
        )
    }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .padding(16.dp)
    ) {
        Text("Payments & Attribution", style = MaterialTheme.typography.headlineSmall, color = Slate900)
        Spacer(modifier = Modifier.height(8.dp))

        Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            KpiMetricCard(
                label = "DAC (Collection)",
                value = MoneyFormatter.formatPaise(uiState.totals.dacPaidPaise),
                accentColor = Emerald600,
                modifier = Modifier.weight(1f)
            )
            KpiMetricCard(
                label = "ECS (Separate)",
                value = MoneyFormatter.formatPaise(uiState.totals.ecsPaidPaise),
                accentColor = Cobalt600,
                modifier = Modifier.weight(1f)
            )
            KpiMetricCard(
                label = "SPECIAL",
                value = MoneyFormatter.formatPaise(uiState.totals.specialPaidPaise),
                accentColor = Cobalt600,
                modifier = Modifier.weight(1f)
            )
        }

        Spacer(modifier = Modifier.height(8.dp))
        Row(
            modifier = Modifier.horizontalScroll(rememberScrollState()),
            horizontalArrangement = Arrangement.spacedBy(8.dp)
        ) {
            listOf("" to "All Types", "DAC" to "DAC Only", "ECS" to "ECS Only", "SPECIAL" to "SPECIAL Only").forEach { (code, label) ->
                FilterChip(
                    selected = uiState.selectedTypeFilter == code,
                    onClick = { onFilterType(code) },
                    label = { Text(label) }
                )
            }
        }

        if (!uiState.message.isNullOrBlank()) {
            Spacer(modifier = Modifier.height(6.dp))
            StatusBadge(uiState.message, BadgeTone.SUCCESS)
        }
        if (!uiState.error.isNullOrBlank()) {
            ErrorBannerCard(message = uiState.error, onRetry = onRetry)
        }

        Spacer(modifier = Modifier.height(8.dp))

        if (uiState.isLoading && uiState.transactions.isEmpty()) {
            LoadingPane("Loading payment ledger...")
        } else if (uiState.transactions.isEmpty() && uiState.discrepancyCases.isEmpty()) {
            EmptyStateCard("No Payment Transactions", "Uploaded payments in your authorized scope will appear here.")
        } else {
            LazyColumn(
                modifier = Modifier.fillMaxSize(),
                verticalArrangement = Arrangement.spacedBy(8.dp)
            ) {
                if (role == UserRole.MANAGEMENT && uiState.discrepancyCases.isNotEmpty()) {
                    items(uiState.discrepancyCases, key = { "disc_${it.id}" }) { dc ->
                        Card(
                            modifier = Modifier.fillMaxWidth(),
                            colors = CardDefaults.cardColors(containerColor = Crimson100)
                        ) {
                            Column(modifier = Modifier.padding(12.dp)) {
                                Text("Settlement Discrepancy: ${dc.agreementId}", fontWeight = FontWeight.Bold, color = Crimson600)
                                Text("${dc.customerName} • Net Paid ${MoneyFormatter.formatPaise(dc.netPaidPaise)} < POS ${MoneyFormatter.formatPaise(dc.principalOutstandingPaise)}")
                                Spacer(modifier = Modifier.height(6.dp))
                                Button(
                                    onClick = { pendingDowngrade = dc },
                                    colors = ButtonDefaults.buttonColors(containerColor = Crimson600),
                                    modifier = Modifier.height(48.dp)
                                ) {
                                    Text("Review & Downgrade Settlement")
                                }
                            }
                        }
                    }
                }

                items(uiState.transactions, key = { "tx_${it.id}" }) { tx ->
                    Card(
                        modifier = Modifier.fillMaxWidth(),
                        colors = CardDefaults.cardColors(containerColor = Color.White)
                    ) {
                        Column(modifier = Modifier.padding(12.dp)) {
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.SpaceBetween
                            ) {
                                Text("${tx.agreementId} • ${tx.paymentType.code}", fontWeight = FontWeight.Bold)
                                Text(MoneyFormatter.formatPaise(tx.amountPaise), fontWeight = FontWeight.Bold)
                            }
                            Text(
                                "Ref: ${tx.sourceReference} • ${DateFormatter.formatUtcIsoToIst(tx.actualPaymentAt)}",
                                style = MaterialTheme.typography.bodyMedium,
                                color = Slate500
                            )
                            Text(
                                "Owner: ${tx.attributedOwnerName ?: "Unattributed"} (${tx.attributionStatus})",
                                style = MaterialTheme.typography.bodyMedium,
                                color = Slate500
                            )
                            Spacer(modifier = Modifier.height(6.dp))
                            Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                                StatusBadge(tx.decision)
                                tx.settlementStatus?.let { SettlementBadge(it) }
                            }
                            if (role == UserRole.MANAGEMENT && tx.decision != "REVERSED") {
                                Spacer(modifier = Modifier.height(8.dp))
                                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                    if (tx.decision != "PAID") {
                                        Button(
                                            onClick = { pendingDecision = tx to "PAID" },
                                            modifier = Modifier.height(48.dp)
                                        ) { Text("Paid") }
                                    }
                                    if (tx.decision != "UNPAID") {
                                        OutlinedButton(
                                            onClick = { pendingDecision = tx to "UNPAID" },
                                            modifier = Modifier.height(48.dp)
                                        ) { Text("Unpaid") }
                                    }
                                    OutlinedButton(
                                        onClick = { pendingReverse = tx },
                                        modifier = Modifier.height(48.dp)
                                    ) { Text("Reverse") }
                                    if (tx.settlementStatus?.code != "FULLY_SETTLED") {
                                        OutlinedButton(
                                            onClick = { pendingSettle = tx },
                                            modifier = Modifier.height(48.dp)
                                        ) { Text("Settle") }
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
    }
}
