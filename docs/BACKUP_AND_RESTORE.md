# Backup & Restore Guide

Reliable point-in-time backups protect active case ownership intervals, payment attributions, settlement locks, and audit logs.

---

## 1. SQLite Live Database (`data/mahavtaar.db`)

Because the application configures SQLite in **WAL (`PRAGMA journal_mode = WAL`)** mode, **never** copy `mahavtaar.db` directly with `cp` while writes may be in flight without also handling `-wal`/`-shm` or using SQLite's online backup API.

### Online Safe Backup (Recommended)
Run SQLite's built-in `.backup` command via `sqlite3` CLI or a short Node maintenance script:
```bash
mkdir -p backups
sqlite3 data/mahavtaar.db ".backup 'backups/mahavtaar_$(date -u +%Y%m%dT%H%M%SZ).db'"
```
Compress and verify archive integrity:
```bash
gzip backups/mahavtaar_*.db
```

### Restore Procedure (SQLite)
1. Stop the running Node server cleanly (`pm2 stop mahavtaar-icm` or stop systemd unit).
2. Move the corrupted or old database aside (including `-wal` and `-shm` files):
   ```bash
   mv data/mahavtaar.db data/mahavtaar.db.bak
   rm -f data/mahavtaar.db-wal data/mahavtaar.db-shm
   ```
3. Decompress and place the verified backup:
   ```bash
   gunzip -c backups/mahavtaar_YYYYMMDDTHHMMSSZ.db.gz > data/mahavtaar.db
   chmod 600 data/mahavtaar.db
   ```
4. Verify schema integrity before restarting:
   ```bash
   sqlite3 data/mahavtaar.db "PRAGMA integrity_check;"
   ```
5. Restart the server and verify `/api/v1/health`.

---

## 2. MySQL 8 Database (`mahavtaar_icm`)

### Online Consistent Backup (`mysqldump`)
Always use `--single-transaction` so InnoDB snapshots remain consistent across `cases`, `case_ownership_history`, and `payment_transactions`:
```bash
mkdir -p backups
mysqldump \
  --single-transaction \
  --routines \
  --triggers \
  --set-gtid-purged=OFF \
  --default-character-set=utf8mb4 \
  -u mahavtaar_app -p mahavtaar_icm \
  | gzip > "backups/mahavtaar_mysql_$(date -u +%Y%m%dT%H%M%SZ).sql.gz"
```

### Restore Procedure (MySQL 8)
1. Put application into maintenance mode / stop write traffic.
2. Restore snapshot:
   ```bash
   gunzip -c backups/mahavtaar_mysql_YYYYMMDDTHHMMSSZ.sql.gz \
     | mysql -u mahavtaar_app -p mahavtaar_icm
   ```
3. Confirm row counts reconcile (`cases`, `payment_transactions`, `case_ownership_history`) and resume application traffic.

---

## 3. Recommended Retention Schedule
- **Daily automated backup** (02:00 IST / 20:30 UTC off-peak), retained for 30 days.
- **Pre-import checkpoint** before committing major monthly Master Allocation or Payment batches.
- **Off-site encrypted copy** stored outside the primary application host.
