package com.mahavtaar.casemanager.ui.navigation

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.Logout
import androidx.compose.material.icons.filled.AccountBalanceWallet
import androidx.compose.material.icons.filled.Assignment
import androidx.compose.material.icons.filled.Dashboard
import androidx.compose.material.icons.filled.LockReset
import androidx.compose.material.icons.filled.SwapHoriz
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.NavigationBar
import androidx.compose.material3.NavigationBarItem
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Tab
import androidx.compose.material3.TabRow
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.unit.dp
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.navigation.NavGraph.Companion.findStartDestination
import androidx.navigation.NavType
import androidx.navigation.compose.NavHost
import androidx.navigation.compose.composable
import androidx.navigation.compose.currentBackStackEntryAsState
import androidx.navigation.compose.rememberNavController
import androidx.navigation.navArgument
import com.mahavtaar.casemanager.domain.model.UserRole
import com.mahavtaar.casemanager.ui.component.BadgeTone
import com.mahavtaar.casemanager.ui.component.StatusBadge
import com.mahavtaar.casemanager.ui.screen.CaseDetailScreen
import com.mahavtaar.casemanager.ui.screen.CasesScreen
import com.mahavtaar.casemanager.ui.screen.DashboardScreen
import com.mahavtaar.casemanager.ui.screen.LoginScreen
import com.mahavtaar.casemanager.ui.screen.PaymentsScreen
import com.mahavtaar.casemanager.ui.screen.ReleasesScreen
import com.mahavtaar.casemanager.ui.screen.RollbackScreen
import com.mahavtaar.casemanager.ui.screen.TransfersScreen
import com.mahavtaar.casemanager.ui.theme.Slate50
import com.mahavtaar.casemanager.ui.theme.Slate900
import com.mahavtaar.casemanager.ui.viewmodel.AuthViewModel
import com.mahavtaar.casemanager.ui.viewmodel.CasesViewModel
import com.mahavtaar.casemanager.ui.viewmodel.DashboardViewModel
import com.mahavtaar.casemanager.ui.viewmodel.PaymentsViewModel
import com.mahavtaar.casemanager.ui.viewmodel.ReleasesViewModel
import com.mahavtaar.casemanager.ui.viewmodel.RollbackViewModel
import com.mahavtaar.casemanager.ui.viewmodel.TransfersViewModel

private object Routes {
    const val DASHBOARD = "dashboard"
    const val CASES = "cases"
    const val CASE_DETAIL = "case_detail/{caseId}"
    const val PAYMENTS = "payments"
    const val WORKFLOWS = "workflows"
    fun caseDetail(caseId: Long) = "case_detail/$caseId"
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun AppNavHost(
    authViewModel: AuthViewModel = hiltViewModel()
) {
    val currentUser by authViewModel.currentUser.collectAsStateWithLifecycle()
    val authUiState by authViewModel.uiState.collectAsStateWithLifecycle()

    val user = currentUser
    if (user == null) {
        LoginScreen(
            uiState = authUiState,
            onLogin = authViewModel::login,
            onBootstrapAdmin = authViewModel::bootstrapAdmin
        )
        return
    }

    val navController = rememberNavController()
    val navBackStackEntry by navController.currentBackStackEntryAsState()
    val currentRoute = navBackStackEntry?.destination?.route

    val dashboardViewModel: DashboardViewModel = hiltViewModel()
    val casesViewModel: CasesViewModel = hiltViewModel()
    val paymentsViewModel: PaymentsViewModel = hiltViewModel()
    val transfersViewModel: TransfersViewModel = hiltViewModel()
    val releasesViewModel: ReleasesViewModel = hiltViewModel()
    val rollbackViewModel: RollbackViewModel = hiltViewModel()

    val dashboardUiState by dashboardViewModel.uiState.collectAsStateWithLifecycle()
    val casesUiState by casesViewModel.uiState.collectAsStateWithLifecycle()
    val paymentsUiState by paymentsViewModel.uiState.collectAsStateWithLifecycle()
    val transfersUiState by transfersViewModel.uiState.collectAsStateWithLifecycle()
    val releasesUiState by releasesViewModel.uiState.collectAsStateWithLifecycle()
    val rollbackUiState by rollbackViewModel.uiState.collectAsStateWithLifecycle()

    var showChangePasswordDialog by remember { mutableStateOf(false) }

    LaunchedEffect(user.id, user.role) {
        dashboardViewModel.load(user.role)
        casesViewModel.refreshCases(dashboardUiState.selectedClientId)
        paymentsViewModel.load(dashboardUiState.selectedClientId)
        transfersViewModel.load(dashboardUiState.selectedClientId)
        releasesViewModel.load(dashboardUiState.selectedClientId)
        rollbackViewModel.load(user.role == UserRole.MANAGEMENT, dashboardUiState.selectedClientId)
    }

    if (showChangePasswordDialog) {
        ChangePasswordDialog(
            isSubmitting = authUiState.isSubmitting,
            message = authUiState.message,
            error = authUiState.error,
            onDismiss = {
                authViewModel.clearBanner()
                showChangePasswordDialog = false
            },
            onSubmit = { currentPw, newPw ->
                authViewModel.changePassword(currentPw, newPw)
            }
        )
    }

    val showBottomBar = currentRoute in setOf(
        Routes.DASHBOARD,
        Routes.CASES,
        Routes.PAYMENTS,
        Routes.WORKFLOWS
    )

    Scaffold(
        containerColor = Slate50,
        topBar = {
            TopAppBar(
                colors = TopAppBarDefaults.topAppBarColors(
                    containerColor = Slate900,
                    titleContentColor = Color.White,
                    actionIconContentColor = Color.White
                ),
                title = {
                    Column {
                        Text(
                            text = "Mahavtaar",
                            style = MaterialTheme.typography.titleMedium,
                            fontWeight = FontWeight.Bold
                        )
                        Text(
                            text = "${user.name} • ${user.role.code}",
                            style = MaterialTheme.typography.labelSmall,
                            color = Color.White.copy(alpha = 0.78f)
                        )
                    }
                },
                actions = {
                    IconButton(onClick = { showChangePasswordDialog = true }) {
                        Icon(
                            imageVector = Icons.Filled.LockReset,
                            contentDescription = "Change password"
                        )
                    }
                    IconButton(onClick = authViewModel::logout) {
                        Icon(
                            imageVector = Icons.AutoMirrored.Filled.Logout,
                            contentDescription = "Sign out"
                        )
                    }
                }
            )
        },
        bottomBar = {
            if (showBottomBar) {
                NavigationBar(containerColor = Color.White) {
                    val items = listOf(
                        Triple(Routes.DASHBOARD, "Dashboard", Icons.Filled.Dashboard),
                        Triple(Routes.CASES, "Cases", Icons.Filled.Assignment),
                        Triple(Routes.PAYMENTS, "Payments", Icons.Filled.AccountBalanceWallet),
                        Triple(Routes.WORKFLOWS, "Workflows", Icons.Filled.SwapHoriz)
                    )
                    items.forEach { (route, label, icon) ->
                        NavigationBarItem(
                            selected = currentRoute == route,
                            onClick = {
                                navController.navigate(route) {
                                    popUpTo(navController.graph.findStartDestination().id) {
                                        saveState = true
                                    }
                                    launchSingleTop = true
                                    restoreState = true
                                }
                            },
                            icon = { Icon(icon, contentDescription = label) },
                            label = { Text(label) }
                        )
                    }
                }
            }
        }
    ) { innerPadding ->
        NavHost(
            navController = navController,
            startDestination = Routes.DASHBOARD,
            modifier = Modifier
                .fillMaxSize()
                .padding(innerPadding)
        ) {
            composable(Routes.DASHBOARD) {
                DashboardScreen(
                    user = user,
                    uiState = dashboardUiState,
                    onSelectClient = { clientId ->
                        dashboardViewModel.load(user.role, clientId)
                        casesViewModel.refreshCases(clientId)
                        paymentsViewModel.load(clientId)
                        transfersViewModel.load(clientId)
                        releasesViewModel.load(clientId)
                        rollbackViewModel.load(user.role == UserRole.MANAGEMENT, clientId)
                    },
                    onRetry = { dashboardViewModel.load(user.role, dashboardUiState.selectedClientId) }
                )
            }

            composable(Routes.CASES) {
                CasesScreen(
                    uiState = casesUiState,
                    onFilterChange = { search, settlementFilter ->
                        casesViewModel.updateFilters(
                            search = search,
                            settlementFilter = settlementFilter,
                            clientId = dashboardUiState.selectedClientId
                        )
                    },
                    onOpenDetail = { caseId ->
                        navController.navigate(Routes.caseDetail(caseId))
                    },
                    onRetry = { casesViewModel.refreshCases(dashboardUiState.selectedClientId) }
                )
            }

            composable(
                route = Routes.CASE_DETAIL,
                arguments = listOf(navArgument("caseId") { type = NavType.LongType })
            ) { backStackEntry ->
                val caseId = backStackEntry.arguments?.getLong("caseId") ?: 0L
                CaseDetailScreen(
                    caseId = caseId,
                    uiState = casesUiState,
                    onLoadDetail = casesViewModel::loadCaseDetail,
                    onBack = { navController.popBackStack() },
                    onAddFeedback = casesViewModel::addFeedback,
                    onSubmitRelease = casesViewModel::submitReleaseRequest
                )
            }

            composable(Routes.PAYMENTS) {
                PaymentsScreen(
                    role = user.role,
                    uiState = paymentsUiState,
                    onFilterType = { paymentType ->
                        paymentsViewModel.load(
                            clientId = dashboardUiState.selectedClientId,
                            paymentType = paymentType
                        )
                    },
                    onDecide = paymentsViewModel::decide,
                    onReverse = paymentsViewModel::reverse,
                    onConfirmSettlement = paymentsViewModel::confirmSettlement,
                    onDowngradeSettlement = { caseId, targetStatus, reason ->
                        paymentsViewModel.downgradeSettlement(
                            caseId = caseId,
                            targetSettlementStatus = targetStatus,
                            targetCaseStatus = if (targetStatus == "FULLY_SETTLED") "Closed Settled" else "Active",
                            reason = reason
                        )
                    },
                    onRetry = { paymentsViewModel.load(dashboardUiState.selectedClientId) }
                )
            }

            composable(Routes.WORKFLOWS) {
                var selectedWorkflowTab by rememberSaveable { mutableIntStateOf(0) }
                val workflowTabs = listOf("Transfers", "Releases", "Rollback")

                Column(modifier = Modifier.fillMaxSize()) {
                    TabRow(selectedTabIndex = selectedWorkflowTab, containerColor = Color.White) {
                        workflowTabs.forEachIndexed { index, title ->
                            Tab(
                                selected = selectedWorkflowTab == index,
                                onClick = { selectedWorkflowTab = index },
                                text = { Text(title) }
                            )
                        }
                    }

                    when (selectedWorkflowTab) {
                        0 -> TransfersScreen(
                            user = user,
                            uiState = transfersUiState,
                            onRespond = transfersViewModel::respond,
                            onCancel = transfersViewModel::cancel,
                            onApprove = transfersViewModel::approve,
                            onRetry = { transfersViewModel.load(dashboardUiState.selectedClientId) }
                        )
                        1 -> ReleasesScreen(
                            role = user.role,
                            uiState = releasesUiState,
                            onReview = releasesViewModel::review,
                            onRetry = { releasesViewModel.load(dashboardUiState.selectedClientId) }
                        )
                        else -> RollbackScreen(
                            role = user.role,
                            uiState = rollbackUiState,
                            onCloseRollback = { rollbackId, remarks ->
                                rollbackViewModel.close(
                                    rollbackId = rollbackId,
                                    remarks = remarks,
                                    isManagement = user.role == UserRole.MANAGEMENT
                                )
                            },
                            onRetry = {
                                rollbackViewModel.load(
                                    isManagement = user.role == UserRole.MANAGEMENT,
                                    clientId = dashboardUiState.selectedClientId
                                )
                            }
                        )
                    }
                }
            }
        }
    }
}

@Composable
private fun ChangePasswordDialog(
    isSubmitting: Boolean,
    message: String?,
    error: String?,
    onDismiss: () -> Unit,
    onSubmit: (currentPassword: String, newPassword: String) -> Unit
) {
    var currentPassword by remember { mutableStateOf("") }
    var newPassword by remember { mutableStateOf("") }

    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text("Change Password") },
        text = {
            Column {
                if (!message.isNullOrBlank()) {
                    StatusBadge(message, BadgeTone.SUCCESS)
                    Spacer(modifier = Modifier.height(8.dp))
                }
                if (!error.isNullOrBlank()) {
                    StatusBadge(error, BadgeTone.DANGER)
                    Spacer(modifier = Modifier.height(8.dp))
                }
                OutlinedTextField(
                    value = currentPassword,
                    onValueChange = { currentPassword = it },
                    label = { Text("Current Password") },
                    singleLine = true,
                    visualTransformation = PasswordVisualTransformation(),
                    modifier = Modifier.fillMaxWidth()
                )
                Spacer(modifier = Modifier.height(10.dp))
                OutlinedTextField(
                    value = newPassword,
                    onValueChange = { newPassword = it },
                    label = { Text("New Password (8+ chars)") },
                    singleLine = true,
                    visualTransformation = PasswordVisualTransformation(),
                    modifier = Modifier.fillMaxWidth()
                )
            }
        },
        confirmButton = {
            Button(
                onClick = { onSubmit(currentPassword, newPassword) },
                enabled = !isSubmitting && currentPassword.isNotBlank() && newPassword.length >= 8
            ) {
                Text(if (isSubmitting) "Updating..." else "Update Password")
            }
        },
        dismissButton = {
            TextButton(onClick = onDismiss) {
                Text("Close")
            }
        }
    )
}
