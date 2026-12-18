package com.mahavtaar.casemanager.ui.component

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.Checkbox
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.mahavtaar.casemanager.domain.model.SettlementStatus
import com.mahavtaar.casemanager.ui.theme.Amber100
import com.mahavtaar.casemanager.ui.theme.Amber800
import com.mahavtaar.casemanager.ui.theme.Cobalt100
import com.mahavtaar.casemanager.ui.theme.Cobalt800
import com.mahavtaar.casemanager.ui.theme.Crimson100
import com.mahavtaar.casemanager.ui.theme.Crimson600
import com.mahavtaar.casemanager.ui.theme.Crimson800
import com.mahavtaar.casemanager.ui.theme.Emerald100
import com.mahavtaar.casemanager.ui.theme.Emerald800
import com.mahavtaar.casemanager.ui.theme.Slate100
import com.mahavtaar.casemanager.ui.theme.Slate200
import com.mahavtaar.casemanager.ui.theme.Slate500
import com.mahavtaar.casemanager.ui.theme.Slate700
import com.mahavtaar.casemanager.ui.theme.Slate900

@Composable
fun StatusBadge(text: String, tone: BadgeTone = BadgeTone.NEUTRAL) {
    val (bg, fg) = when (tone) {
        BadgeTone.SUCCESS -> Emerald100 to Emerald800
        BadgeTone.INFO -> Cobalt100 to Cobalt800
        BadgeTone.WARNING -> Amber100 to Amber800
        BadgeTone.DANGER -> Crimson100 to Crimson800
        BadgeTone.NEUTRAL -> Slate100 to Slate700
    }
    Box(
        modifier = Modifier
            .background(bg, RoundedCornerShape(4.dp))
            .padding(horizontal = 8.dp, vertical = 3.dp)
            .semantics { contentDescription = "Status $text" }
    ) {
        Text(
            text = text,
            color = fg,
            style = MaterialTheme.typography.labelMedium,
            fontWeight = FontWeight.SemiBold
        )
    }
}

enum class BadgeTone { NEUTRAL, SUCCESS, INFO, WARNING, DANGER }

@Composable
fun SettlementBadge(status: SettlementStatus, hasDiscrepancy: Boolean = false) {
    val tone = when (status) {
        SettlementStatus.FULLY_SETTLED -> if (hasDiscrepancy) BadgeTone.DANGER else BadgeTone.SUCCESS
        SettlementStatus.PENDING_SETTLEMENT_REVIEW -> BadgeTone.INFO
        SettlementStatus.PARTIALLY_PAID -> BadgeTone.WARNING
        SettlementStatus.UNPAID -> BadgeTone.NEUTRAL
    }
    val label = if (hasDiscrepancy) "${status.code} (Discrepancy)" else status.code
    StatusBadge(text = label, tone = tone)
}

@Composable
fun KpiMetricCard(
    label: String,
    value: String,
    subtitle: String? = null,
    accentColor: Color = Slate900,
    modifier: Modifier = Modifier
) {
    Card(
        modifier = modifier
            .border(1.dp, Slate200, RoundedCornerShape(8.dp)),
        shape = RoundedCornerShape(8.dp),
        colors = CardDefaults.cardColors(containerColor = Color.White),
        elevation = CardDefaults.cardElevation(defaultElevation = 0.dp)
    ) {
        Column(modifier = Modifier.padding(12.dp)) {
            Text(
                text = label.uppercase(),
                style = MaterialTheme.typography.labelMedium,
                color = Slate500
            )
            Spacer(modifier = Modifier.height(4.dp))
            Text(
                text = value,
                style = MaterialTheme.typography.titleLarge,
                color = accentColor,
                fontWeight = FontWeight.Bold
            )
            if (!subtitle.isNullOrBlank()) {
                Spacer(modifier = Modifier.height(2.dp))
                Text(
                    text = subtitle,
                    style = MaterialTheme.typography.bodyMedium,
                    color = Slate500
                )
            }
        }
    }
}

@Composable
fun LoadingPane(message: String = "Loading data...") {
    Box(
        modifier = Modifier
            .fillMaxSize()
            .padding(24.dp),
        contentAlignment = Alignment.Center
    ) {
        Column(horizontalAlignment = Alignment.CenterHorizontally) {
            CircularProgressIndicator(color = Slate900)
            Spacer(modifier = Modifier.height(12.dp))
            Text(text = message, style = MaterialTheme.typography.bodyMedium, color = Slate500)
        }
    }
}

@Composable
fun ErrorBannerCard(message: String, onRetry: (() -> Unit)? = null) {
    Surface(
        modifier = Modifier
            .fillMaxWidth()
            .padding(vertical = 8.dp),
        color = Crimson100,
        shape = RoundedCornerShape(8.dp)
    ) {
        Row(
            modifier = Modifier.padding(12.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.SpaceBetween
        ) {
            Text(
                text = message,
                color = Crimson800,
                style = MaterialTheme.typography.bodyMedium,
                modifier = Modifier.weight(1f)
            )
            if (onRetry != null) {
                Spacer(modifier = Modifier.width(8.dp))
                TextButton(onClick = onRetry) {
                    Text("Retry", color = Crimson800, fontWeight = FontWeight.Bold)
                }
            }
        }
    }
}

@Composable
fun EmptyStateCard(title: String, subtitle: String) {
    Card(
        modifier = Modifier
            .fillMaxWidth()
            .border(1.dp, Slate200, RoundedCornerShape(8.dp)),
        colors = CardDefaults.cardColors(containerColor = Color.White)
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .padding(24.dp),
            horizontalAlignment = Alignment.CenterHorizontally
        ) {
            Text(text = title, style = MaterialTheme.typography.titleMedium, color = Slate900)
            Spacer(modifier = Modifier.height(4.dp))
            Text(text = subtitle, style = MaterialTheme.typography.bodyMedium, color = Slate500)
        }
    }
}

@Composable
fun ConfirmationActionDialog(
    title: String,
    summary: String,
    confirmLabel: String,
    isDanger: Boolean = false,
    requireReason: Boolean = false,
    showRemarksField: Boolean = true,
    remarksLabel: String = "Remarks / Reason",
    showOverrideCheckbox: Boolean = false,
    overrideLabel: String = "Override executive capacity limit",
    onDismiss: () -> Unit,
    onConfirm: (remarks: String, overrideChecked: Boolean) -> Unit
) {
    var remarks by remember { mutableStateOf("") }
    var overrideChecked by remember { mutableStateOf(false) }

    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text(text = title, style = MaterialTheme.typography.titleLarge) },
        text = {
            Column {
                Text(text = summary, style = MaterialTheme.typography.bodyMedium, color = Slate700)
                if (showRemarksField) {
                    Spacer(modifier = Modifier.height(12.dp))
                    OutlinedTextField(
                        value = remarks,
                        onValueChange = { remarks = it },
                        label = { Text(if (requireReason) "$remarksLabel (Required)" else "$remarksLabel (Optional)") },
                        modifier = Modifier.fillMaxWidth(),
                        minLines = 2
                    )
                }
                if (showOverrideCheckbox) {
                    Spacer(modifier = Modifier.height(8.dp))
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Checkbox(checked = overrideChecked, onCheckedChange = { overrideChecked = it })
                        Text(text = overrideLabel, style = MaterialTheme.typography.bodyMedium)
                    }
                }
            }
        },
        confirmButton = {
            Button(
                onClick = { onConfirm(remarks.trim(), overrideChecked) },
                enabled = !requireReason || remarks.trim().isNotEmpty(),
                colors = ButtonDefaults.buttonColors(
                    containerColor = if (isDanger) Crimson600 else Slate900
                )
            ) {
                Text(confirmLabel)
            }
        },
        dismissButton = {
            TextButton(onClick = onDismiss) {
                Text("Cancel")
            }
        }
    )
}
