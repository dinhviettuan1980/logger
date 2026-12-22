#!/usr/bin/env bash
# Dựng một cụm PostgreSQL riêng cho Logger dưới user thường (không cần sudo):
# chỉ nghe qua unix socket trong $PGBASE/run, RAM nhỏ. Chạy bằng pm2 qua deploy/ecosystem.vps.cjs.
set -euo pipefail
PGBIN=${PGBIN:-/usr/lib/postgresql/16/bin}
PGBASE=${PGBASE:-$HOME/logger-pg}
mkdir -p "$PGBASE/run"
chmod 700 "$PGBASE" "$PGBASE/run"
if [ ! -f "$PGBASE/data/PG_VERSION" ]; then
  "$PGBIN/initdb" -D "$PGBASE/data" -U "$USER" -A peer --encoding=UTF8 --locale=C.UTF-8 >/dev/null
  cat >> "$PGBASE/data/postgresql.conf" <<CONF
# --- Logger ---
listen_addresses = ''
unix_socket_directories = '$PGBASE/run'
unix_socket_permissions = 0700
max_connections = 20
shared_buffers = 32MB
work_mem = 4MB
maintenance_work_mem = 32MB
wal_buffers = 1MB
max_wal_size = 256MB
log_destination = 'stderr'
CONF
  echo "initdb xong: $PGBASE/data"
fi
echo "DATABASE_URL=postgres://$USER@$(printf %s "$PGBASE/run" | sed 's#/#%2F#g')/logger"
