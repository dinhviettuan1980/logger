// VPS (không Docker): Postgres riêng của Logger + Logger.
//   bash deploy/pg-local.sh && pm2 start deploy/ecosystem.vps.cjs && pm2 save
const path = require('node:path');
const home = process.env.HOME;
const root = path.resolve(__dirname, '..');
module.exports = {
  apps: [
    {
      name: 'logger-db',
      script: '/usr/lib/postgresql/16/bin/postgres',
      args: `-D ${home}/logger-pg/data`,
      interpreter: 'none',
      kill_timeout: 30000, // để Postgres tắt sạch (SIGINT = fast shutdown)
      autorestart: true,
    },
    {
      name: 'logger',
      cwd: path.join(root, 'server'),
      script: 'src/index.js',
      env: { NODE_ENV: 'production' }, // cấu hình còn lại trong server/.env
      max_memory_restart: '200M',
    },
  ],
};
