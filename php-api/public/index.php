<?php

declare(strict_types=1);

$composerAutoload = dirname(__DIR__) . '/vendor/autoload.php';
if (is_file($composerAutoload)) {
    require_once $composerAutoload;
} else {
    spl_autoload_register(static function (string $class): void {
        if (!str_starts_with($class, 'App\\')) {
            return;
        }
        $rel = str_replace('\\', '/', substr($class, 4)) . '.php';
        $path = dirname(__DIR__) . '/src/' . $rel;
        if (is_file($path)) {
            require_once $path;
        }
    });
}

use App\Controllers\AllocationsController;
use App\Controllers\AuthController;
use App\Controllers\CasesController;
use App\Controllers\ClientsUsersController;
use App\Controllers\ImportsController;
use App\Controllers\PaymentsController;
use App\Controllers\ReleasesController;
use App\Controllers\ReportsDashboardController;
use App\Controllers\RollbackController;
use App\Controllers\TransfersController;
use App\Core\Config;
use App\Core\Database;
use App\Core\Response;
use App\Core\Security;

Config::load();

// Security Headers
header('X-Content-Type-Options: nosniff');
header('X-Frame-Options: SAMEORIGIN');
header('Referrer-Policy: strict-origin-when-cross-origin');
header('Permissions-Policy: camera=(), microphone=(), geolocation=()');

// CORS Allowlist
$origin = $_SERVER['HTTP_ORIGIN'] ?? '';
$allowedOrigins = Config::allowedOrigins();
if ($origin !== '' && (in_array('*', $allowedOrigins, true) || in_array($origin, $allowedOrigins, true))) {
    header('Access-Control-Allow-Origin: ' . $origin);
    header('Vary: Origin');
    header('Access-Control-Allow-Methods: GET, POST, PUT, PATCH, DELETE, OPTIONS');
    header('Access-Control-Allow-Headers: Content-Type, Authorization, X-Requested-With');
    header('Access-Control-Allow-Credentials: true');
}

$method = strtoupper($_SERVER['REQUEST_METHOD'] ?? 'GET');
if ($method === 'OPTIONS') {
    http_response_code(204);
    exit;
}

$ipAddress = $_SERVER['REMOTE_ADDR'] ?? null;
$requestRef = $_SERVER['HTTP_X_REQUEST_ID'] ?? bin2hex(random_bytes(8));

$rawUri = parse_url($_SERVER['REQUEST_URI'] ?? '/', PHP_URL_PATH) ?: '/';
$scriptDir = rtrim(str_replace('\\', '/', dirname($_SERVER['SCRIPT_NAME'] ?? '')), '/');
if ($scriptDir !== '' && $scriptDir !== '/' && str_starts_with($rawUri, $scriptDir)) {
    $rawUri = substr($rawUri, strlen($scriptDir)) ?: '/';
}

// Normalize prefix aliases so /api/v1/allocation-strategies* and /api/v1/settlements* work identically
$path = $rawUri;
if (str_starts_with($path, '/api/v1/allocation-strategies')) {
    $suffix = substr($path, strlen('/api/v1/allocation-strategies'));
    $path = '/api/v1/allocations/strategies' . $suffix;
} elseif (str_starts_with($path, '/api/v1/settlements')) {
    $suffix = substr($path, strlen('/api/v1/settlements'));
    $path = '/api/v1/payments/settlements' . $suffix;
}

try {
    if ($method === 'GET' && $path === '/api/v1/health') {
        $pdo = Database::connection();
        $pdo->query('SELECT 1');
        Response::json(['status' => 'ok', 'timezone' => 'UTC', 'backend' => 'php8.2-mysql']);
    }

    $pdo = Database::connection();

    // Public Auth Endpoints
    if ($method === 'GET' && $path === '/api/v1/auth/status') {
        AuthController::status($pdo);
    }
    if ($method === 'POST' && $path === '/api/v1/auth/bootstrap-admin') {
        AuthController::bootstrapAdmin($pdo);
    }
    if ($method === 'POST' && $path === '/api/v1/auth/login') {
        AuthController::login($pdo);
    }

    // All remaining /api/v1/* endpoints require valid bearer session
    $user = Security::requireAuth($pdo);

    if ($method === 'POST' && $path === '/api/v1/auth/logout') {
        AuthController::logout($pdo, $user);
    }
    if ($method === 'GET' && $path === '/api/v1/auth/me') {
        AuthController::me($pdo, $user);
    }
    if ($method === 'POST' && $path === '/api/v1/auth/change-password') {
        AuthController::changePassword($pdo, $user);
    }

    // Clients, Users, Organization & Settings
    if ($method === 'GET' && $path === '/api/v1/clients') {
        ClientsUsersController::listClients($pdo, $user);
    }
    if ($method === 'POST' && $path === '/api/v1/clients') {
        ClientsUsersController::createClient($pdo, $user);
    }
    if ($method === 'PATCH' && preg_match('#^/api/v1/clients/(\d+)$#', $path, $m)) {
        ClientsUsersController::updateClient($pdo, $user, (int) $m[1]);
    }
    if ($method === 'GET' && preg_match('#^/api/v1/clients/(\d+)/settings$#', $path, $m)) {
        ClientsUsersController::getClientSettings($pdo, $user, (int) $m[1]);
    }
    if ($method === 'PUT' && preg_match('#^/api/v1/clients/(\d+)/settings$#', $path, $m)) {
        ClientsUsersController::updateClientSetting($pdo, $user, (int) $m[1]);
    }

    if ($method === 'GET' && $path === '/api/v1/executives') {
        ClientsUsersController::listExecutives($pdo, $user);
    }
    if ($method === 'GET' && $path === '/api/v1/users') {
        ClientsUsersController::listUsers($pdo, $user);
    }
    if ($method === 'POST' && $path === '/api/v1/users') {
        ClientsUsersController::createUser($pdo, $user);
    }
    if ($method === 'PATCH' && preg_match('#^/api/v1/users/(\d+)$#', $path, $m)) {
        ClientsUsersController::updateUser($pdo, $user, (int) $m[1]);
    }

    if ($method === 'GET' && $path === '/api/v1/organizations/current') {
        ClientsUsersController::getCurrentOrganization($pdo, $user);
    }
    if ($method === 'PATCH' && $path === '/api/v1/organizations/current') {
        ClientsUsersController::updateCurrentOrganization($pdo, $user);
    }

    if ($method === 'GET' && $path === '/api/v1/settings') {
        ClientsUsersController::getSettings($pdo, $user);
    }
    if ($method === 'PUT' && $path === '/api/v1/settings') {
        ClientsUsersController::updateSetting($pdo, $user);
    }
    if ($method === 'GET' && $path === '/api/v1/settings/backup.db') {
        Response::error('Raw binary database downloads are disabled for tenant isolation. Use POST /api/v1/settings/export-org-backup with password verification.', 410);
    }
    if ($method === 'POST' && $path === '/api/v1/settings/export-org-backup') {
        ClientsUsersController::exportOrgBackup($pdo, $user);
    }
    if ($method === 'GET' && $path === '/api/v1/audit-logs') {
        ClientsUsersController::getAuditLogs($pdo, $user);
    }

    // Cases & Ownership History
    if ($method === 'GET' && $path === '/api/v1/cases/saved-filters') {
        CasesController::listSavedFilters($pdo, $user);
    }
    if ($method === 'POST' && $path === '/api/v1/cases/saved-filters') {
        CasesController::saveFilter($pdo, $user);
    }
    if ($method === 'DELETE' && preg_match('#^/api/v1/cases/saved-filters/(\d+)$#', $path, $m)) {
        CasesController::deleteSavedFilter($pdo, $user, (int) $m[1]);
    }
    if ($method === 'GET' && $path === '/api/v1/cases/export.csv') {
        CasesController::exportCsv($pdo, $user);
    }
    if ($method === 'GET' && $path === '/api/v1/cases') {
        CasesController::listCases($pdo, $user);
    }
    if ($method === 'GET' && preg_match('#^/api/v1/cases/(\d+)$#', $path, $m)) {
        CasesController::getCaseDetail($pdo, $user, (int) $m[1]);
    }
    if ($method === 'POST' && preg_match('#^/api/v1/cases/(\d+)/feedback$#', $path, $m)) {
        CasesController::addFeedback($pdo, $user, (int) $m[1]);
    }
    if ($method === 'POST' && preg_match('#^/api/v1/cases/(\d+)/notes$#', $path, $m)) {
        CasesController::addNote($pdo, $user, (int) $m[1]);
    }
    if ($method === 'POST' && preg_match('#^/api/v1/cases/(\d+)/documents$#', $path, $m)) {
        CasesController::uploadDocument($pdo, $user, (int) $m[1]);
    }
    if ($method === 'GET' && preg_match('#^/api/v1/cases/(\d+)/documents/(\d+)/download$#', $path, $m)) {
        CasesController::downloadDocument($pdo, $user, (int) $m[1], (int) $m[2]);
    }
    if ($method === 'DELETE' && preg_match('#^/api/v1/cases/(\d+)/documents/(\d+)$#', $path, $m)) {
        CasesController::deleteDocument($pdo, $user, (int) $m[1], (int) $m[2]);
    }
    if ($method === 'POST' && preg_match('#^/api/v1/cases/(\d+)/restrict$#', $path, $m)) {
        CasesController::toggleRestriction($pdo, $user, (int) $m[1]);
    }
    if ($method === 'PATCH' && preg_match('#^/api/v1/cases/(\d+)/attributes$#', $path, $m)) {
        CasesController::updateAttributes($pdo, $user, (int) $m[1]);
    }
    if ($method === 'GET' && preg_match('#^/api/v1/ownership/(\d+)$#', $path, $m)) {
        CasesController::getOwnership($pdo, $user, (int) $m[1]);
    }

    // Master Allocation Imports
    if ($method === 'GET' && $path === '/api/v1/imports/master-template.csv') {
        ImportsController::masterTemplate();
    }
    if ($method === 'GET' && $path === '/api/v1/imports/batches') {
        ImportsController::listBatches($pdo, $user);
    }
    if ($method === 'POST' && $path === '/api/v1/imports/master/parse') {
        ImportsController::parseMaster($pdo, $user);
    }
    if ($method === 'POST' && preg_match('#^/api/v1/imports/master/(\d+)/validate$#', $path, $m)) {
        ImportsController::validateMaster($pdo, $user, (int) $m[1]);
    }
    if ($method === 'POST' && preg_match('#^/api/v1/imports/master/(\d+)/commit$#', $path, $m)) {
        ImportsController::commitMaster($pdo, $user, (int) $m[1]);
    }
    if ($method === 'GET' && preg_match('#^/api/v1/imports/batches/(\d+)/errors\.csv$#', $path, $m)) {
        ImportsController::exportErrors($pdo, $user, (int) $m[1]);
    }

    // Allocations
    if ($method === 'GET' && $path === '/api/v1/allocations/filters-meta') {
        AllocationsController::filtersMeta($pdo, $user);
    }
    if ($method === 'POST' && $path === '/api/v1/allocations/select-summary') {
        AllocationsController::selectSummary($pdo, $user);
    }
    if ($method === 'POST' && $path === '/api/v1/allocations/preview') {
        AllocationsController::preview($pdo, $user);
    }
    if ($method === 'POST' && $path === '/api/v1/allocations/commit') {
        AllocationsController::commit($pdo, $user);
    }
    if ($method === 'GET' && $path === '/api/v1/allocations/bulk-template.csv') {
        AllocationsController::bulkTemplate();
    }
    if ($method === 'POST' && $path === '/api/v1/allocations/bulk-parse') {
        AllocationsController::bulkParse($pdo, $user);
    }
    if ($method === 'POST' && $path === '/api/v1/allocations/bulk-validate') {
        AllocationsController::bulkValidate($pdo, $user);
    }
    if ($method === 'GET' && $path === '/api/v1/allocations/strategies') {
        AllocationsController::listStrategies($pdo, $user);
    }
    if ($method === 'POST' && $path === '/api/v1/allocations/strategies') {
        AllocationsController::saveStrategy($pdo, $user);
    }
    if ($method === 'DELETE' && preg_match('#^/api/v1/allocations/strategies/(\d+)$#', $path, $m)) {
        AllocationsController::deleteStrategy($pdo, $user, (int) $m[1]);
    }
    if ($method === 'GET' && $path === '/api/v1/allocations/batches') {
        AllocationsController::listBatches($pdo, $user);
    }
    if ($method === 'GET' && preg_match('#^/api/v1/allocations/batches/(\d+)$#', $path, $m)) {
        AllocationsController::getBatchDetail($pdo, $user, (int) $m[1]);
    }
    if ($method === 'GET' && preg_match('#^/api/v1/allocations/batches/(\d+)/errors\.csv$#', $path, $m)) {
        AllocationsController::exportBatchErrors($pdo, $user, (int) $m[1]);
    }

    // Releases
    if ($method === 'GET' && $path === '/api/v1/releases/reasons') {
        ReleasesController::getReasons($pdo, $user);
    }
    if ($method === 'PUT' && $path === '/api/v1/releases/reasons') {
        ReleasesController::updateReasons($pdo, $user);
    }
    if ($method === 'GET' && $path === '/api/v1/releases/ready-pool') {
        ReleasesController::readyPool($pdo, $user);
    }
    if ($method === 'GET' && $path === '/api/v1/releases') {
        ReleasesController::listRequests($pdo, $user);
    }
    if ($method === 'POST' && $path === '/api/v1/releases') {
        ReleasesController::createRequest($pdo, $user);
    }
    if ($method === 'POST' && preg_match('#^/api/v1/releases/(\d+)/review$#', $path, $m)) {
        ReleasesController::reviewRequest($pdo, $user, (int) $m[1]);
    }
    if ($method === 'POST' && preg_match('#^/api/v1/releases/(\d+)/resubmit$#', $path, $m)) {
        ReleasesController::resubmit($pdo, $user, (int) $m[1]);
    }

    // Transfers & Direct Reassignment
    if ($method === 'GET' && $path === '/api/v1/transfers') {
        TransfersController::list($pdo, $user);
    }
    if ($method === 'POST' && $path === '/api/v1/transfers') {
        TransfersController::create($pdo, $user, $ipAddress, $requestRef);
    }
    if ($method === 'POST' && $path === '/api/v1/transfers/direct-reassign') {
        TransfersController::directReassign($pdo, $user, $ipAddress, $requestRef);
    }
    if ($method === 'POST' && preg_match('#^/api/v1/transfers/(\d+)/respond$#', $path, $m)) {
        TransfersController::respond($pdo, $user, (int) $m[1], $ipAddress, $requestRef);
    }
    if ($method === 'POST' && preg_match('#^/api/v1/transfers/(\d+)/cancel$#', $path, $m)) {
        TransfersController::cancel($pdo, $user, (int) $m[1], $ipAddress, $requestRef);
    }
    if ($method === 'POST' && preg_match('#^/api/v1/transfers/(\d+)/approve$#', $path, $m)) {
        TransfersController::approve($pdo, $user, (int) $m[1], $ipAddress, $requestRef);
    }

    // Payments & Settlements
    if ($method === 'GET' && $path === '/api/v1/payments/template.csv') {
        PaymentsController::templateCsv();
    }
    if ($method === 'GET' && $path === '/api/v1/payments') {
        PaymentsController::listTransactions($pdo, $user);
    }
    if ($method === 'POST' && $path === '/api/v1/payments/upload') {
        PaymentsController::uploadLegacy($pdo, $user, $ipAddress, $requestRef);
    }
    if ($method === 'POST' && $path === '/api/v1/payments/batches/parse') {
        PaymentsController::parseBatch($pdo, $user);
    }
    if ($method === 'POST' && preg_match('#^/api/v1/payments/batches/(\d+)/validate$#', $path, $m)) {
        PaymentsController::validateBatch($pdo, $user, (int) $m[1]);
    }
    if ($method === 'POST' && preg_match('#^/api/v1/payments/batches/(\d+)/commit$#', $path, $m)) {
        PaymentsController::commitBatch($pdo, $user, (int) $m[1], $ipAddress, $requestRef);
    }
    if ($method === 'GET' && preg_match('#^/api/v1/payments/batches/(\d+)/errors\.csv$#', $path, $m)) {
        PaymentsController::exportBatchErrors($pdo, $user, (int) $m[1]);
    }
    if ($method === 'POST' && preg_match('#^/api/v1/payments/(\d+)/decision$#', $path, $m)) {
        PaymentsController::decide($pdo, $user, (int) $m[1], $ipAddress, $requestRef);
    }
    if ($method === 'POST' && preg_match('#^/api/v1/payments/(\d+)/reverse$#', $path, $m)) {
        PaymentsController::reverse($pdo, $user, (int) $m[1], $ipAddress, $requestRef);
    }
    if ($method === 'POST' && preg_match('#^/api/v1/payments/(\d+)/resolve-attribution$#', $path, $m)) {
        PaymentsController::resolveAttribution($pdo, $user, (int) $m[1], $ipAddress, $requestRef);
    }
    if ($method === 'POST' && $path === '/api/v1/payments/settlements/confirm') {
        PaymentsController::confirmSettlement($pdo, $user, $ipAddress, $requestRef);
    }
    if ($method === 'POST' && $path === '/api/v1/payments/settlements/downgrade') {
        PaymentsController::downgradeSettlement($pdo, $user, $ipAddress, $requestRef);
    }

    // Rollback
    if ($method === 'GET' && $path === '/api/v1/rollback') {
        RollbackController::list($pdo, $user);
    }
    if ($method === 'GET' && $path === '/api/v1/rollback/eligible-cases') {
        RollbackController::eligibleCases($pdo, $user);
    }
    if ($method === 'POST' && $path === '/api/v1/rollback/assign') {
        RollbackController::assign($pdo, $user, $ipAddress, $requestRef);
    }
    if ($method === 'POST' && preg_match('#^/api/v1/rollback/(\d+)/close$#', $path, $m)) {
        RollbackController::close($pdo, $user, (int) $m[1], $ipAddress, $requestRef);
    }

    // Dashboards & 22 Reports + Intelligence
    if ($method === 'GET' && $path === '/api/v1/dashboard/management') {
        ReportsDashboardController::managementDashboard($pdo, $user);
    }
    if ($method === 'GET' && $path === '/api/v1/dashboard/employee') {
        ReportsDashboardController::employeeDashboard($pdo, $user);
    }
    if ($method === 'GET' && $path === '/api/v1/reports/catalog') {
        ReportsDashboardController::catalog($user);
    }
    if ($method === 'GET' && $path === '/api/v1/reports/intelligence') {
        ReportsDashboardController::intelligence($pdo, $user);
    }
    if ($method === 'GET' && preg_match('#^/api/v1/reports/([A-Za-z0-9_]+)/export\.csv$#', $path, $m)) {
        ReportsDashboardController::exportReportCsv($pdo, $user, $m[1], $ipAddress, $requestRef);
    }
    if ($method === 'GET' && preg_match('#^/api/v1/reports/([A-Za-z0-9_]+)$#', $path, $m)) {
        ReportsDashboardController::getReport($pdo, $user, $m[1]);
    }

    Response::error('API endpoint not found.', 404);
} catch (Throwable $e) {
    $debug = Config::bool('APP_DEBUG', false);
    Response::error($debug ? $e->getMessage() : 'Internal server error.', 500);
}
