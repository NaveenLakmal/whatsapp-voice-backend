module.exports = {
  apps: [
    {
      name: 'whatsapp-voice-backend',
      script: 'dist/main.js',
      exec_mode: 'fork',
      instances: 1,
      node_args: ['--liftoff-only', '--max-old-space-size=256'],
      max_memory_restart: '512M',
      env: {
        NODE_ENV: 'production',
        MALLOC_ARENA_MAX: '2',
      },
    },
  ],
};
