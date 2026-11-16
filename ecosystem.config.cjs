// PM2 process file — `pm2 start ecosystem.config.cjs --env production`
//
// Keep instances at 1 (fork mode). Socket.io rooms and the express-rate-limit
// counters live in process memory; running several instances would split them
// (a dealer's notification could be emitted from a process they aren't connected
// to). Scaling out needs the Socket.io Redis adapter + a shared rate-limit store first.
module.exports = {
  apps: [
    {
      name: "returndesk-api",
      script: "server.js",
      cwd: __dirname,
      exec_mode: "fork",
      instances: 1,
      autorestart: true, // server.js exits on uncaught exceptions — PM2 brings it back
      max_restarts: 20,
      min_uptime: "10s", // a crash within 10s of start counts as a failed restart
      restart_delay: 2000,
      max_memory_restart: "512M",
      kill_timeout: 8000, // give the SIGINT/SIGTERM handler time to close HTTP + DB pool
      time: true, // timestamp PM2's stdout/stderr logs
      env_production: {
        NODE_ENV: "production",
      },
    },
  ],
};
