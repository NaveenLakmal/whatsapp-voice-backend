import { Logger } from '@nestjs/common';
import { CorsOptions } from '@nestjs/common/interfaces/external/cors-options.interface';

const corsLogger = new Logger('CorsPolicy');

const VERCEL_PREVIEW_ORIGIN_RE =
  /^https:\/\/[a-z0-9-]+(?:-[a-z0-9-]+)*\.vercel\.app$/i;

function normalizeOrigin(value: string): string {
  return value.trim().replace(/\/+$/, '').toLowerCase();
}

function matchesWildcardOrigin(
  normalizedOrigin: string,
  pattern: string,
): boolean {
  const normalizedPattern = normalizeOrigin(pattern);
  if (!normalizedPattern.includes('*')) {
    return normalizedOrigin === normalizedPattern;
  }

  const escaped = normalizedPattern
    .replace(/[.+?^${}()|[\]\\]/g, '\\$&')
    .replace(/\*/g, '[a-z0-9.-]+');
  return new RegExp(`^${escaped}$`, 'i').test(normalizedOrigin);
}

export function isOriginAllowed(
  origin: string | undefined,
  allowedOrigins: string[],
  allowVercelPreviews: boolean,
): boolean {
  if (!origin) return true;

  const normalized = normalizeOrigin(origin);
  if (
    allowedOrigins.some((allowed) => matchesWildcardOrigin(normalized, allowed))
  ) {
    return true;
  }

  if (allowVercelPreviews && VERCEL_PREVIEW_ORIGIN_RE.test(normalized)) {
    return true;
  }

  return false;
}

export function createCorsOptions(
  allowedOrigins: string[],
  allowVercelPreviews: boolean,
): CorsOptions {
  return {
    origin: (origin, callback) => {
      const allowed = isOriginAllowed(
        origin,
        allowedOrigins,
        allowVercelPreviews,
      );
      if (!allowed && origin) {
        corsLogger.warn(`Blocked CORS origin: ${origin}`);
      }
      callback(null, allowed);
    },
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: [
      'Content-Type',
      'x-api-key',
      'Authorization',
      'Accept',
      'X-Requested-With',
    ],
    credentials: true,
  };
}
