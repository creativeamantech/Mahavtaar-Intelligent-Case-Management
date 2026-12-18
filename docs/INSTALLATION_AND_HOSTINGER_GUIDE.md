# Installation & Hostinger Production Deployment Guide

## 1. Runtime Options Overview

Mahavtaar Intelligent Case Manager includes:
1. **Live Full-Stack Runtime (Node.js 22 + Express + React + SQLite)**: Uses Node 22 built-in `node:sqlite` (`DatabaseSync` at `./data/mahavtaar.db`) in WAL mode with zero external database installation required.
2. **MySQL 8 Schema & Migration Pack (`/database/mysql/`)**: Production-ready MySQL 8 DDL (`001_schema.sql`), reference seeds (`002_seed_defaults.sql`), and entity-relationship specification (`ER_DIAGRAM.md`) for dedicated MySQL 8 hosting environments.

---

## 2. Local / Server Quickstart (Node.js 22 + SQLite)

### Prerequisites
- **Node.js v22.14+** (required for built-in `node:sqlite`)
- **npm 10+**

### Steps
1. Install dependencies:
   ```bash
   npm install
   ```
2. Configure environment variables (copy `.env.example` or export in shell; never commit secrets):
   - `PORT=3000`
   - `NODE_ENV=production` (for built deployment)
3. Build the production frontend bundle:
   ```bash
   npm run build
   ```
4. Start the Express + SPA server:
   ```bash
   npm start
   ```
5. Open `http://localhost:3000` in your browser.
   - On first launch with an empty database, the **First-Time Administrator Setup Wizard** renders automatically so you can create the primary organization and `MANAGEMENT` user securely without any default admin password.
   - Optionally use **Load Demo Portfolio** inside the Management dashboard to evaluate all workflows safely; click **Clear Demo Data** before importing live bank portfolios.

---

## 3. MySQL 8 Database Provisioning (`/database/mysql/`)

If deploying onto an external MySQL 8 instance (or Hostinger Business/Cloud MySQL database):

1. Create a UTF-8 database and dedicated non-root database user:
   ```sql
   CREATE DATABASE mahavtaar_icm CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
   CREATE USER 'mahavtaar_app'@'%' IDENTIFIED BY '<STRONG_RANDOM_PASSWORD>';
   GRANT SELECT, INSERT, UPDATE, DELETE, CREATE, ALTER, INDEX ON mahavtaar_icm.* TO 'mahavtaar_app'@'%';
   FLUSH PRIVILEGES;
   ```
2. Execute the schema and default lookups in order:
   ```bash
   mysql -u mahavtaar_app -p mahavtaar_icm < database/mysql/001_schema.sql
   mysql -u mahavtaar_app -p mahavtaar_icm < database/mysql/002_seed_defaults.sql
   ```
3. Verify tables (`organizations`, `clients`, `users`, `cases`, `case_ownership_history`, `payment_transactions`, `rollback_cases`, etc.) and `UTC` session timezone (`SET time_zone = '+00:00'`).

---

## 4. Hostinger Deployment Checklist

### Option A — Hostinger VPS / Node.js Hosting (Recommended for this Codebase)
1. Provision a Hostinger VPS (Ubuntu 24.04) or Node.js Cloud Web App with Node 22.
2. Upload the repository (excluding `node_modules/` and `.git/`), then run:
   ```bash
   npm ci --omit=dev
   npm run build
   ```
3. Run the application as a persistent daemon on port `3000` via `systemd` or `pm2`:
   ```bash
   PORT=3000 NODE_ENV=production pm2 start "npx tsx server.ts" --name mahavtaar-icm
   pm2 save
   ```
4. Place **Nginx** or **LiteSpeed** in front of `127.0.0.1:3000` with HTTPS enabled (Let's Encrypt TLS 1.2/1.3), HSTS, and `client_max_body_size 20m;` for bulk Excel/CSV uploads.
5. Ensure `./data/` is owned exclusively by the service user (`chmod 700 data`) and excluded from public web roots.

### Security & Hardening Checklist
- **HTTPS Mandatory**: Enforce HTTPS redirect in Nginx/Apache so `Bearer` tokens and passwords never travel in plaintext.
- **No Hardcoded Credentials**: Never commit passwords or API keys into `.env` or source files.
- **Rate Limiting & Brute-Force Protection**: Login endpoints enforce per-IP throttling (`checkLoginRateLimit`).
- **Session Expiry**: Bearer tokens are generated via `crypto.randomBytes(32)`, persisted in `user_sessions` with expiry checks, and cleared on logout.
- **File Upload Guards**: `multer` runs in memory with strict `15 MB` upload limits and `.csv`/`.xls`/`.xlsx` extension validation.
