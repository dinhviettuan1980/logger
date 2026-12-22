// pm2 (VPS không có Docker): pm2 start ecosystem.config.cjs && pm2 save
module.exports = {
  apps: [
    {
      name: 'logger',
      cwd: __dirname + '/server',
      script: 'src/index.js',
      env: { NODE_ENV: 'production' }, // cấu hình còn lại trong server/.env
      max_memory_restart: '200M',
    },
  ],
};
