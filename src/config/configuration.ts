function parseIntEnv(value: string | undefined, fallback: number): number {
  const parsed = Number.parseInt(value ?? '', 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function parseNonNegativeIntEnv(
  value: string | undefined,
  fallback: number,
): number {
  const parsed = Number.parseInt(value ?? '', 10);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback;
}

function parseFloatEnv(value: string | undefined, fallback: number): number {
  const parsed = Number.parseFloat(value ?? '');
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function parseBoolEnv(value: string | undefined, fallback: boolean): boolean {
  if (value === undefined || value.trim() === '') return fallback;
  return value.trim().toLowerCase() === 'true';
}

function parseCsvEnv(value: string | undefined, fallback: string[]): string[] {
  if (!value || !value.trim()) return fallback;
  return value
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
}

const DEFAULT_CORS_ORIGINS = [
  'http://localhost:3001',
  'http://localhost:3000',
  'https://naveenlakmal.me',
  'https://www.naveenlakmal.me',
];

export default () => {
  const nodeEnv = process.env.NODE_ENV ?? 'development';
  const corsOrigins = parseCsvEnv(
    process.env.CORS_ORIGINS,
    DEFAULT_CORS_ORIGINS,
  );
  const frontendUrl = process.env.FRONTEND_URL?.trim();
  if (frontendUrl && !corsOrigins.includes(frontendUrl)) {
    corsOrigins.push(frontendUrl);
  }

  return {
    port: parseIntEnv(process.env.PORT, 3002),
    nodeEnv,

    cors: {
      origins: corsOrigins,
      allowVercelPreviews: parseBoolEnv(
        process.env.CORS_ALLOW_VERCEL_PREVIEWS,
        false,
      ),
    },

    portfolioChat: {
      sessionCookieName:
        process.env.PORTFOLIO_SESSION_COOKIE_NAME?.trim() ||
        'portfolio_chat_session',
    },

    bridge: {
      chatBridgeUrl:
        process.env.CHAT_BRIDGE_URL?.trim() || 'ws://127.0.0.1:3003',
      secret: process.env.VOICE_BRIDGE_SECRET?.trim() || '',
      callAuthSecret: process.env.CALL_AUTH_SECRET?.trim() || '',
      requestTimeoutMs: parseIntEnv(process.env.BRIDGE_RPC_TIMEOUT_MS, 20_000),
      disconnectGraceMs: parseNonNegativeIntEnv(
        process.env.BRIDGE_DISCONNECT_GRACE_MS,
        5_000,
      ),
      reconnectInitialMs: parseIntEnv(
        process.env.BRIDGE_RECONNECT_INITIAL_MS,
        500,
      ),
      reconnectMaxMs: parseIntEnv(process.env.BRIDGE_RECONNECT_MAX_MS, 15_000),
    },

    calling: {
      enabled: parseBoolEnv(process.env.WHATSAPP_CALLING_ENABLED, true),
      maxDurationMs: parseIntEnv(
        process.env.CALL_MAX_DURATION_MS,
        15 * 60 * 1000,
      ),
      ringTimeoutMs: parseIntEnv(process.env.CALL_RING_TIMEOUT_MS, 45 * 1000),
      feederBufferSeconds: parseFloatEnv(
        process.env.CALL_FEEDER_BUFFER_SECONDS,
        0.6,
      ),
      lazyInit: parseBoolEnv(process.env.CALL_WASM_LAZY_INIT, false),
      idleDestroyMs: parseNonNegativeIntEnv(
        process.env.CALL_WASM_IDLE_DESTROY_MS,
        5 * 60 * 1000,
      ),
      pthreadPoolSize: parseIntEnv(process.env.CALL_WASM_PTHREAD_POOL_SIZE, 20),
    },
  };
};
