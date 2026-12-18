package com.mahavtaar.casemanager.ui.screen

import androidx.compose.foundation.clickable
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
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.FilterChip
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.mahavtaar.casemanager.domain.model.SettlementStatus
import com.mahavtaar.casemanager.ui.component.BadgeTone
import com.mahavtaar.casemanager.ui.component.EmptyStateCard
import com.mahavtaar.casemanager.ui.component.ErrorBannerCard
import com.mahavtaar.casemanager.ui.component.LoadingPane
import com.mahavtaar.casemanager.ui.component.SettlementBadge
import com.mahavtaar.casemanager.ui.component.StatusBadge
import com.mahavtaar.casemanager.ui.theme.Emerald600
import com.mahavtaar.casemanager.ui.theme.Slate500
import com.mahavtaar.casemanager.ui.theme.Slate900
import com.mahavtaar.casemanager.ui.viewmodel.CasesUiState
import com.mahavtaar.casemanager.util.DateFormatter
import com.mahavtaar.casemanager.util.MoneyFormatter

@Composable
fun CasesScreen(
    uiState: CasesUiState,
    onFilterChange: (search: String, settlementFilter: String) -> Unit,
    onOpenDetail: (Long) -> Unit,
    onRetry: () -> Unit
) {
    var searchInput by remember(uiState.searchQuery) { mutableStateOf(uiState.searchQuery) }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .padding(16.dp)
    ) {
        Text("Cases Portfolio", style = MaterialTheme.typography.headlineSmall, color = Slate900)
        Spacer(modifier = Modifier.height(8.dp))

        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            verticalAlignment = Alignment.CenterVertically
        ) {
            OutlinedTextField(
                value = searchInput,
                onValueChange = { searchInput = it },
                label = { Text("Search Agreement / Customer / City") },
                singleLine = true,
                modifier = Modifier.weight(1f)
            )
            Button(
                onClick = { onFilterChange(searchInput, uiState.settlementFilter) },
                modifier = Modifier.height(52.dp)
            ) {
                Text("Go")
            }
        }

        Spacer(modifier = Modifier.height(8.dp))
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .horizontalScroll(rememberScrollState()),
            horizontalArrangement = Arrangement.spacedBy(8.dp)
        ) {
            listOf("" to "All", "UNPAID" to "UNPAID", "PARTIALLY_PAID" to "PARTIALLY_PAID", "PENDING_SETTLEMENT_REVIEW" to "PENDING_SETTLEMENT", "FULLY_SETTLED" to "FULLY_SETTLED").forEach { (code, label) ->
                FilterChip(
                    selected = uiState.settlementFilter == code,
                    onClick = { onFilterChange(searchInput, code) },
                    label = { Text(label) }
                )
            }
        }

        if (!uiState.error.isNullOrBlank()) {
            ErrorBannerCard(message = uiState.error, onRetry = onRetry)
        }

        Spacer(modifier = Modifier.height(8.dp))

        if (uiState.isLoading && uiState.cases.isEmpty()) {
            LoadingPane("Loading cases...")
        } else if (uiState.cases.isEmpty()) {
            EmptyStateCard("No matching cases", "Try clearing filters or refreshing.")
        } else {
            LazyColumn(
                modifier = Modifier.fillMaxSize(),
                verticalArrangement = Arrangement.spacedBy(8.dp)
            ) {
                items(uiState.cases, key = { it.id }) { item ->
                    Card(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clickable { onOpenDetail(item.id) },
                        colors = CardDefaults.cardColors(containerColor = Color.White)
                    ) {
                        Column(modifier = Modifier.padding(12.dp)) {
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.SpaceBetween
                            ) {
                                Text(item.agreementId, fontWeight = FontWeight.Bold, color = Slate900)
                                Text(
                                    MoneyFormatter.formatPaise(item.principalOutstandingPaise),
                                    fontWeight = FontWeight.Bold,
                                    color = Slate900
                                )
                            }
                            Spacer(modifier = Modifier.height(2.dp))
                            Text(
                                "${item.customerName} • ${item.city ?: "—"} • Bucket ${item.bucket ?: "—"}",
                                style = MaterialTheme.typography.bodyMedium,
                                color = Slate500
                            )
                            Spacer(modifier = Modifier.height(6.dp))
                            Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                                StatusBadge(item.caseStatus)
                                SettlementBadge(item.settlementStatus, item.settlementDiscrepancyFlag)
                            }
                            Spacer(modifier = Modifier.height(4.dp))
                            Text(
                                "DAC: ${MoneyFormatter.formatPaise(item.dacPaidPaise)} | ECS: ${MoneyFormatter.formatPaise(item.ecsPaidPaise)} | SPL: ${MoneyFormatter.formatPaise(item.specialPaidPaise)}",
                                style = MaterialTheme.typography.labelMedium,
                                color = Emerald600
                            )
                        }
                    }
                }
            }
        }
    }
}

@Composable
fun CaseDetailScreen(
    caseId: Long,
    uiState: CasesUiState,
    onLoadDetail: (Long) -> Unit,
    onBack: () -> Unit,
    onAddFeedback: (caseId: Long, type: String, status: String, remarks: String) -> Unit,
    onSubmitRelease: (caseId: Long, reason: String, remarks: String, lastFeedback: String) -> Unit
) {
    LaunchedEffect(caseId) {
        onLoadDetail(caseId)
    }

    var feedbackRemarks by remember { mutableStateOf("") }
    var releaseRemarks by remember { mutableStateOf("") }
    var selectedReason by remember { mutableStateOf("") }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .verticalScroll(rememberScrollState())
            .padding(16.dp)
    ) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            IconButton(onClick = onBack) {
                Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = "Back to cases")
            }
            Text("Case Detail", style = MaterialTheme.typography.headlineSmall)
        }

        if (!uiState.actionMessage.isNullOrBlank()) {
            StatusBadge(uiState.actionMessage, BadgeTone.SUCCESS)
            Spacer(modifier = Modifier.height(8.dp))
        }
        if (!uiState.error.isNullOrBlank()) {
            ErrorBannerCard(message = uiState.error, onRetry = { onLoadDetail(caseId) })
        }

        val detail = uiState.selectedDetail
        if (uiState.detailLoading && detail == null) {
            LoadingPane("Loading case details...")
            return
        }
        if (detail == null) return

        val c = detail.caseItem
        Card(modifier = Modifier.fillMaxWidth(), colors = CardDefaults.cardColors(containerColor = Color.White)) {
            Column(modifier = Modifier.padding(14.dp)) {
                Text(c.agreementId, style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.Bold)
                Text("${c.customerName} (${c.clientName})", color = Slate500)
                Spacer(modifier = Modifier.height(6.dp))
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    StatusBadge(c.caseStatus)
                    SettlementBadge(c.settlementStatus, c.settlementDiscrepancyFlag)
                }
                Spacer(modifier = Modifier.height(8.dp))
                Text("POS: ${MoneyFormatter.formatPaise(c.principalOutstandingPaise)} | EMI: ${MoneyFormatter.formatPaise(c.emiAmountPaise)}")
                Text("City: ${c.city ?: "—"} | Bucket: ${c.bucket ?: "—"} | Owner: ${c.currentOwnerName ?: "Unassigned"}")
                Text("DAC: ${MoneyFormatter.formatPaise(c.dacPaidPaise)} | ECS: ${MoneyFormatter.formatPaise(c.ecsPaidPaise)} | SPL: ${MoneyFormatter.formatPaise(c.specialPaidPaise)}", color = Emerald600)
            }
        }

        Spacer(modifier = Modifier.height(14.dp))
        Text("Log Field Feedback", style = MaterialTheme.typography.titleMedium)
        Spacer(modifier = Modifier.height(6.dp))
        OutlinedTextField(
            value = feedbackRemarks,
            onValueChange = { feedbackRemarks = it },
            label = { Text("Customer visit / call remarks") },
            modifier = Modifier.fillMaxWidth(),
            minLines = 2
        )
        Spacer(modifier = Modifier.height(8.dp))
        Button(
            onClick = {
                onAddFeedback(c.id, "Call / Field Follow-Up", "Contacted", feedbackRemarks)
                feedbackRemarks = ""
            },
            enabled = feedbackRemarks.isNotBlank(),
            modifier = Modifier.height(48.dp)
        ) {
            Text("Save Feedback")
        }

        if (c.caseStatus == "Active" && uiState.releaseReasons.isNotEmpty()) {
            Spacer(modifier = Modifier.height(16.dp))
            Text("Request Case Release", style = MaterialTheme.typography.titleMedium)
            Spacer(modifier = Modifier.height(6.dp))
            val reasonToUse = selectedReason.ifBlank { uiState.releaseReasons.first() }
            Row(modifier = Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                uiState.releaseReasons.forEach { reason ->
                    FilterChip(
                        selected = reasonToUse == reason,
                        onClick = { selectedReason = reason },
                        label = { Text(reason) }
                    )
                }
            }
            OutlinedTextField(
                value = releaseRemarks,
                onValueChange = { releaseRemarks = it },
                label = { Text("Release justification remarks") },
                modifier = Modifier.fillMaxWidth()
            )
            Spacer(modifier = Modifier.height(8.dp))
            OutlinedButton(
                onClick = {
                    onSubmitRelease(c.id, reasonToUse, releaseRemarks, c.lastFeedback ?: releaseRemarks)
                    releaseRemarks = ""
                },
                enabled = releaseRemarks.isNotBlank(),
                modifier = Modifier.height(48.dp)
            ) {
                Text("Submit Release Request")
            }
        }

        Spacer(modifier = Modifier.height(16.dp))
        Text("Ownership Timeline [assigned_at, released_at)", style = MaterialTheme.typography.titleMedium)
        detail.ownership.forEach { oh ->
            Card(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(vertical = 4.dp),
                colors = CardDefaults.cardColors(containerColor = Color.White)
            ) {
                Column(modifier = Modifier.padding(10.dp)) {
                    Text("${oh.ownerName ?: "User #${oh.ownerId}"} (${oh.assignmentType})", fontWeight = FontWeight.SemiBold)
                    Text(
                        "${DateFormatter.formatUtcIsoToIst(oh.assignedAt)} -> ${oh.releasedAt?.let { DateFormatter.formatUtcIsoToIst(it) } ?: "OPEN"}",
                        style = MaterialTheme.typography.bodyMedium,
                        color = Slate500
                    )
                }
            }
        }
    }
}
