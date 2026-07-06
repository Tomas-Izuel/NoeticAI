#!/usr/bin/env bash
# Daily Postgres backup for the noeticai-prod EC2 instance.
#
# Runs `pg_dump` against the `postgres` compose service and uploads the
# gzip'd dump to s3://noeticai-docs-prod/backups/. Relies on the EC2 instance
# profile (noeticai-ec2-role + infra/iam/noeticai-server-policy.json) for S3
# write access — no AWS keys needed on the box.
#
# Install (see docs/pipelines/2026-07-05-bedrock-only-migration/04-aws-rollout.md
# for the full runbook):
#   1. scp this file to /home/ec2-user/noeticai/pg-backup.sh
#   2. chmod +x /home/ec2-user/noeticai/pg-backup.sh
#   3. Add the crontab line at the bottom of this file (as ec2-user):
#        crontab -e
#
# Retention: S3 lifecycle rule (not this script) should expire
# backups/*.sql.gz after N days — configure via:
#   aws s3api put-bucket-lifecycle-configuration --bucket noeticai-docs-prod \
#     --lifecycle-configuration file://infra/backup/lifecycle.json
# (a starter lifecycle.json is NOT included here — pick a retention window
# with the team before enabling one; 30 days is a reasonable beta default.)

set -euo pipefail

COMPOSE_DIR="/home/ec2-user/noeticai"
COMPOSE_FILE="${COMPOSE_DIR}/docker-compose.prod.yml"
BUCKET="noeticai-docs-prod"
DB_NAME="noeticai"
DB_USER="postgres"
TIMESTAMP="$(date -u +%Y-%m-%dT%H-%M-%SZ)"
OUT_FILE="/tmp/noeticai-pg-backup-${TIMESTAMP}.sql.gz"

cd "$COMPOSE_DIR"

echo "[pg-backup] dumping ${DB_NAME} at ${TIMESTAMP}"
docker compose -f "$COMPOSE_FILE" exec -T postgres \
  pg_dump -U "$DB_USER" -d "$DB_NAME" --no-owner --no-privileges \
  | gzip > "$OUT_FILE"

SIZE=$(stat -c%s "$OUT_FILE" 2>/dev/null || stat -f%z "$OUT_FILE")
if [ "$SIZE" -lt 1024 ]; then
  echo "[pg-backup] ERROR: dump suspiciously small (${SIZE} bytes) — not uploading" >&2
  rm -f "$OUT_FILE"
  exit 1
fi

echo "[pg-backup] uploading to s3://${BUCKET}/backups/"
aws s3 cp "$OUT_FILE" "s3://${BUCKET}/backups/$(basename "$OUT_FILE")" --only-show-errors

rm -f "$OUT_FILE"
echo "[pg-backup] done"

# --- crontab line (as ec2-user; `crontab -e`) ---
# Runs daily at 03:15 UTC (low-traffic beta hours) and appends to a log file
# for troubleshooting missed/failed runs.
#
# 15 3 * * * /home/ec2-user/noeticai/pg-backup.sh >> /home/ec2-user/noeticai/pg-backup.log 2>&1
