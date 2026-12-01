#!/usr/bin/env bash
# Runs ON THE DROPLET from the repo checkout (invoked by .github/workflows/deploy-*.yml).
#
# Flow: build everything off to the side -> back up the database -> apply migrations
#       -> swap in the new backend + frontend -> restart -> health check
#       -> on failure, restore the previous backend/frontend and code, and exit non-zero.
#
# Required environment:
#   APP_DIR            e.g. /var/www/salesapp-production
#   DEPLOY_SHA         commit to deploy (already verified green by CI)
#   PREV_SHA           commit that was live before this deploy
#   SERVICE_NAMES      space-separated systemd units to try, first that exists wins
#   HEALTHCHECK_URL    e.g. http://127.0.0.1:5000/health/ready
#   DATABASE_BACKUP_URL  postgres:// URL used only for pg_dump (set SKIP_DB_BACKUP=true to bypass, not recommended)
# Optional:
#   BACKUP_DIR         default /var/backups/salesapp
#   BACKUP_KEEP        number of pre-deploy dumps to keep, default 14
set -Eeuo pipefail

: "${APP_DIR:?}" "${DEPLOY_SHA:?}" "${PREV_SHA:?}" "${SERVICE_NAMES:?}" "${HEALTHCHECK_URL:?Set the HEALTHCHECK_URL repository/environment variable}"
BACKUP_DIR="${BACKUP_DIR:-/var/backups/salesapp}"
BACKUP_KEEP="${BACKUP_KEEP:-14}"

cd "$APP_DIR"
PUBLISH_DIR="$APP_DIR/backend_publish"
NEXT_DIR="$APP_DIR/backend_publish_next"
PREV_DIR="$APP_DIR/backend_publish_prev"
FE_DIST="$APP_DIR/frontend/dist"
FE_NEXT="$APP_DIR/frontend/dist_next"
FE_PREV="$APP_DIR/frontend/dist_prev"
# Uploaded customer files live under wwwroot/uploads; never copy over or delete them.
RSYNC_EXCLUDES=(--exclude 'wwwroot/uploads/' --exclude 'wwwroot/uploads')

log() { echo "[$(date -u +%H:%M:%S)] $*"; }

service=""
for s in $SERVICE_NAMES; do
  if systemctl list-unit-files "$s" --no-legend 2>/dev/null | grep -q "$s"; then service="$s"; break; fi
done
[ -n "$service" ] || { echo "None of the services exist: $SERVICE_NAMES"; exit 1; }
log "Service: $service | deploying $DEPLOY_SHA (previous $PREV_SHA)"

# 1. Build off to the side. Nothing live is touched if this fails.
log "Publishing backend..."
rm -rf "$NEXT_DIR"
dotnet publish backend/backend.csproj -c Release -o "$NEXT_DIR"

log "Building frontend..."
( cd frontend && npm ci --no-audit --no-fund && npx tsc -b && npx vite build --outDir "$FE_NEXT" --emptyOutDir )

# 2. Database backup before any schema change.
if [ "${SKIP_DB_BACKUP:-false}" != "true" ]; then
  : "${DATABASE_BACKUP_URL:?Set the DATABASE_BACKUP_URL secret (or SKIP_DB_BACKUP=true to bypass)}"
  command -v pg_dump >/dev/null || { echo "pg_dump is not installed on this server"; exit 1; }
  mkdir -p "$BACKUP_DIR"
  dump="$BACKUP_DIR/predeploy-$(date -u +%Y%m%dT%H%M%SZ)-${DEPLOY_SHA:0:7}.dump"
  log "Backing up database to $dump ..."
  pg_dump --format=custom --no-owner --dbname="$DATABASE_BACKUP_URL" --file="$dump"
  ls -1t "$BACKUP_DIR"/predeploy-*.dump 2>/dev/null | tail -n +"$((BACKUP_KEEP + 1))" | xargs -r rm -f
else
  log "WARNING: database backup skipped (SKIP_DB_BACKUP=true)"
  dump=""
fi

# 3. Migrations (after the backup).
log "Applying EF Core migrations..."
dotnet ef database update --project backend/backend.csproj

rollback() {
  log "ROLLING BACK to $PREV_SHA"
  if [ -d "$PREV_DIR" ]; then
    rsync -a --delete "${RSYNC_EXCLUDES[@]}" "$PREV_DIR/" "$PUBLISH_DIR/"
  fi
  if [ -d "$FE_PREV" ]; then
    rm -rf "$FE_DIST" && mv "$FE_PREV" "$FE_DIST"
  fi
  git reset --hard "$PREV_SHA" >/dev/null
  sudo systemctl restart "$service" || true
  sudo systemctl reload nginx || true
  log "Rolled back code. Schema changes from migrations are NOT reverted automatically."
  [ -n "${dump:-}" ] && log "Pre-deploy database backup: $dump (restore with pg_restore --clean if needed)"
}

# 4. Keep a copy of the live build, then swap in the new one.
mkdir -p "$PUBLISH_DIR"
rsync -a --delete "${RSYNC_EXCLUDES[@]}" "$PUBLISH_DIR/" "$PREV_DIR/"
rm -rf "$FE_PREV"
[ -d "$FE_DIST" ] && cp -a "$FE_DIST" "$FE_PREV"

log "Activating new backend..."
rsync -a --delete "${RSYNC_EXCLUDES[@]}" "$NEXT_DIR/" "$PUBLISH_DIR/"
sudo systemctl restart "$service" || log "systemctl restart reported an error; the health check decides."

# 5. Health check (readiness includes a database ping).
log "Waiting for $HEALTHCHECK_URL ..."
healthy=false
for _ in $(seq 1 30); do
  if curl -fsS --max-time 5 "$HEALTHCHECK_URL" >/dev/null 2>&1; then healthy=true; break; fi
  sleep 3
done
if [ "$healthy" != "true" ]; then
  log "Backend failed its health check."
  sudo journalctl -u "$service" -n 60 --no-pager || true
  rollback
  exit 1
fi

log "Activating new frontend..."
rm -rf "$FE_DIST" && mv "$FE_NEXT" "$FE_DIST"
sudo nginx -t && sudo systemctl reload nginx

rm -rf "$NEXT_DIR"
log "Deployment of $DEPLOY_SHA finished. Previous build kept in $PREV_DIR and $FE_PREV for manual rollback."
