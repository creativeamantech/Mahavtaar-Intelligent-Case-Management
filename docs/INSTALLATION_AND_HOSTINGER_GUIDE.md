# Installation, Hostinger Business PHP + MySQL & Android Deployment Guide

## 1. Production & Reference Runtime Architecture

Mahavtaar Intelligent Case Manager includes:
1. **Production PHP 8.2+ PDO/MySQL Backend (`/php-api/`)**: Native REST JSON API backed by MySQL 8 / MariaDB (`PDO::ATTR_EMULATE_PREPARES => false`, strict `DECIMAL(15,2)` / integer-paise monetary precision, UTC database session timezone), designed directly for **Hostinger Business** shared/cloud hosting.
2. **MySQL / MariaDB Schema & Migration Pack (`/database/mysql/`)**:
   - `001_schema.sql` — Core InnoDB tables (`DECIMAL(15,2)`, half-open `[assigned_at, released_at)` ownership constraints, normalized Section 5 `settlement_status` ENUM, 2-role `MANAGEMENT`/`EMPLOYEE` ENUM).
   - `002_seed_defaults.sql` — Reference roles and permissions.
   - `003_schema_hardening.sql` — Idempotent column/ENUM hardening and composite performance indexes for existing databases.
3. **React Web Management Interface (`/src/`)**: Built with Vite + TypeScript + Tailwind CSS, sharing the exact `/api/v1/*` JSON contract with Android.
4. **Native Android Application (`/android/`)**: Kotlin + Jetpack Compose + Material 3 + Hilt + Room offline cache + Retrofit 2 consuming the same `/api/v1/*` REST backend.
5. **Local Evaluation / Express + SQLite Runtime (`/server/`)**: Node.js 22 built-in `node:sqlite` (`./data/mahavtaar.db`) in WAL mode on port `3000` for zero-setup verification and parallel reconciliation.

---

## 2. Hostinger Business (PHP 8.2+ & MySQL/MariaDB) Deployment

### 2.1 MySQL / MariaDB Provisioning
1. In **Hostinger hPanel -> Databases -> Management**, create a MySQL database (e.g. `u123456_mahavtaar`) and a dedicated database user.
2. Import the SQL files in strict sequence via **phpMyAdmin** or SSH `mysql`:
   ```bash
   mysql -u u123456_app -p u123456_mahavtaar < database/mysql/001_schema.sql
   mysql -u u123456_app -p u123456_mahavtaar < database/mysql/002_seed_defaults.sql
   mysql -u u123456_app -p u123456_mahavtaar < database/mysql/003_schema_hardening.sql
   ```

### 2.2 PHP 8.2+ API Deployment
1. Set PHP version to **8.2** (or **8.3**) in Hostinger hPanel -> **Advanced -> PHP Configuration**. Ensure extensions `pdo_mysql`, `mbstring`, `zip`, `simplexml`, and `json` are enabled.
2. Upload `/php-api/` outside the public web root if possible, or upload the repository and point your API subdomain (e.g. `api.yourdomain.com`) document root to `/php-api/public/`.
   - `/php-api/public/.htaccess` automatically routes all `/api/v1/*` requests to `index.php`, forwards the `Authorization` header for Apache CGI/FastCGI, and blocks access to dotfiles.
3. Copy `/php-api/.env.example` to `/php-api/.env` and configure:
   ```dotenv
   APP_ENV=production
   APP_DEBUG=false
   DB_HOST=localhost
   DB_PORT=3306
   DB_NAME=u123456_mahavtaar
   DB_USER=u123456_app
   DB_PASS=<STRONG_RANDOM_PASSWORD>
   CORS_ALLOWED_ORIGINS=https://portal.yourdomain.com
   SESSION_TTL_HOURS=24
   UPLOAD_STORAGE_DIR=../storage/uploads
   ```
4. Protect upload storage outside `public/`:
   ```bash
   mkdir -p php-api/storage/uploads
   chmod 750 php-api/storage/uploads
   ```
5. Verify API readiness:
   ```bash
   curl -i https://api.yourdomain.com/api/v1/health
   ```
   Expected JSON: `{"status":"ok","timezone":"UTC","backend":"php8.2-mysql"}`.

### 2.3 React Web Frontend Build
1. Set `VITE_API_BASE_URL` (when hosting React separately from `/php-api/public`) or proxy `/api/v1` on the same domain, then build:
   ```bash
   npm ci
   npm run build
   ```
2. Upload the contents of `/dist/` to Hostinger `public_html/` alongside an SPA `.htaccess` fallback to `index.html`.

---

## 3. SQLite to MySQL Data Migration & Parallel Verification

Use `/php-api/bin/migrate_sqlite_to_mysql.php` to migrate historical records from `./data/mahavtaar.db` into an empty MySQL schema without losing primary keys, ownership intervals, payment attributions, or audit hash chains:

1. **Pre-flight Dry Run (Read-Only Reconciliation)**:
   ```bash
   php php-api/bin/migrate_sqlite_to_mysql.php --sqlite=./data/mahavtaar.db --dry-run
   ```
2. **Execute Transactional Migration**:
   ```bash
   php php-api/bin/migrate_sqlite_to_mysql.php --sqlite=./data/mahavtaar.db
   ```
   - Automatically verifies total `cases.principal_outstanding` and confirmed `PAID` `DAC` totals match SQLite to the exact paisa before committing.
   - Normalized legacy statuses (`Already Paid` -> `Closed Settled`, settlement ENUM codes) are applied cleanly.
   - **Important Password Notice**: Existing Node `scrypt` password hashes migrated from SQLite cannot be verified natively by Hostinger PHP `password_verify()`. After migrating, reset user passwords via **Management -> Users** (or regenerate Argon2id/Bcrypt hashes).
3. **Rollback & Recovery Procedure**:
   - Before cutover, keep a point-in-time snapshot of `./data/mahavtaar.db` and `mysqldump` backup.
   - Run Express (`port 3000`) and PHP (`api.yourdomain.com`) in parallel read verification comparing `/api/v1/dashboard/management` KPI totals before pointing DNS/clients to PHP.
   - If any discrepancy appears after cutover, switch the frontend/Android `API_BASE_URL` or Apache virtualhost back to the previous runtime immediately and inspect `audit_logs` + `case_settlement_events`.

---

## 4. Native Android Application (`/android/`)

1. Open `/android/` in **Android Studio** (JDK 17, Android Gradle Plugin 8.5+).
2. Copy `/android/local.properties.example` to `/android/local.properties` and set your backend URL (never hardcode keys/URLs in source):
   ```properties
   API_BASE_URL=https://api.yourdomain.com/
   ```
   For local Android Emulator testing against port 3000:
   ```properties
   API_BASE_URL=http://10.0.2.2:3000/
   ```
3. Build or run via Gradle:
   ```bash
   ./gradlew testDebugUnitTest assembleDebug
   ```
   Production release builds enforce HTTPS via `res/xml/network_security_config.xml` and R8 minification.

---

## 5. Local Development & Testing (Node.js 22 + SQLite)

1. Install dependencies: `npm install`
2. Verify automated test suites:
   ```bash
   node --experimental-strip-types --test tests/verify_*.ts
   ```
3. Production Node server: `npm run build && npm start` (runs on port `3000`).
4. On an empty database, open the app and complete the **First-Time Administrator Setup Wizard** to create the primary `MANAGEMENT` account.
