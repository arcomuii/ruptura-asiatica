// pm2: proceso permanente. El daemon duerme y despierta solo en los
// chequeos 06:05/10:05 Monterrey; no necesita cron_restart.
module.exports = {
  apps: [{
    name: 'asiatico-auto',
    script: 'asiatico-auto.js',
    cwd: __dirname,
    autorestart: true,
    max_restarts: 20,
    restart_delay: 10000,
    out_file: 'logs/asiatico-out.log',
    error_file: 'logs/asiatico-error.log',
    merge_logs: true,
    time: true,
    env: { NODE_ENV: 'production' },
  }],
};
