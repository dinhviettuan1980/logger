#!/usr/bin/env bash
# Chạy trên VPS:  sudo bash ~/logger/deploy/nginx-install.sh
# Thêm /logger/ vào site tuandv.id.vn (sau SSO gate). Tự sao lưu; nginx -t lỗi thì khôi phục.
set -euo pipefail
SITE=${SITE:-/etc/nginx/sites-enabled/tuandv.id.vn}
SNIP=/etc/nginx/snippets/logger.conf
ANCHOR='include /etc/nginx/snippets/keycloak.conf;'
here=$(cd "$(dirname "$0")" && pwd)
# Sao lưu NGOÀI sites-enabled (nginx nạp mọi file trong đó → trùng server_name).
BACKUP_DIR=${BACKUP_DIR:-/root/nginx-backups}
mkdir -p "$BACKUP_DIR"
BACKUP="$BACKUP_DIR/$(basename "$SITE").bak-logger-$(date +%Y%m%d%H%M%S)"
cp "$SITE" "$BACKUP"
install -m 644 "$here/nginx-logger.conf" "$SNIP"
if ! grep -q 'snippets/logger.conf' "$SITE"; then
  grep -q "$ANCHOR" "$SITE" || { echo "Không thấy dòng '$ANCHOR' trong $SITE"; exit 1; }
  sed -i "s#^\(\s*\)$ANCHOR#&\n\1include $SNIP;#" "$SITE"
fi
if nginx -t; then
  systemctl reload nginx
  echo "Xong: https://tuandv.id.vn/logger/"
else
  cp "$BACKUP" "$SITE"
  echo "nginx -t lỗi — đã khôi phục $SITE"
  exit 1
fi
