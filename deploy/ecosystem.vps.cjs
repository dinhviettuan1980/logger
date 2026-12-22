// VPS (không Docker), chạy từ thư mục repo:
//   bash deploy/pg-local.sh                                  # dựng Postgres riêng (một lần)
//   pm2 start /usr/lib/postgresql/16/bin/postgres --name logger-db --interpreter none \
//       --kill-timeout 30000 -- -D $HOME/logger-pg/data       # Postgres của Logger
//   /usr/lib/postgresql/16/bin/createdb -h $HOME/logger-pg/run logger   # một lần
//   pm2 start deploy/ecosystem.vps.cjs && pm2 save           # Logger
const path = require('node:path');
module.exports = {
  apps: [
    {
      name: 'logger',
      cwd: path.resolve(__dirname, '..', 'server'),
      script: 'src/index.js',
      env: { NODE_ENV: 'production' }, // cấu hình còn lại trong server/.env
      max_memory_restart: '200M',
    },
  ],
};
