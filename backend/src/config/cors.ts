import { env } from './env';

const DEFAULT_PRODUCTION_ORIGINS = [
  'https://connectx.vercel.app',
  'https://connectx-virat.vercel.app',
  'https://connect-x-virat-singhs-projects-5e142460.vercel.app',
];

const LOCAL_DEV_ORIGINS = [
  'http://localhost:5173',
  'http://127.0.0.1:5173',
  'http://localhost:4173',
  'http://127.0.0.1:4173',
  'http://localhost:5000',
  'http://127.0.0.1:5000',
  'http://localhost:10000',
  'http://127.0.0.1:10000',
];

function normalizeOrigin(value: string): string {
  return value.trim().replace(/\/+$/, '');
}

/**
 * Builds the explicit set of allowed CORS origins from environment config and known deployment URLs.
 */
export function getAllowedOrigins(): string[] {
  const origins = new Set<string>(DEFAULT_PRODUCTION_ORIGINS);

  const envOrigins = [
    env.FRONTEND_URL,
    env.CORS_ORIGINS,
    process.env.VERCEL_PROJECT_PRODUCTION_URL ? `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}` : '',
    process.env.VERCEL_URL ? `https://${process.env.VERCEL_URL}` : '',
  ];

  for (const entry of envOrigins) {
    if (!entry) continue;
    for (const part of entry.split(',')) {
      const normalized = normalizeOrigin(part);
      if (normalized) {
        origins.add(normalized);
      }
    }
  }

  if (env.NODE_ENV !== 'production') {
    for (const localOrigin of LOCAL_DEV_ORIGINS) {
      origins.add(localOrigin);
    }
  }

  return Array.from(origins);
}

/**
 * Checks whether an HTTP Origin header is explicitly allowed for CORS and Socket.IO.
 */
export function isOriginAllowed(origin: string | undefined): boolean {
  // Allow non-browser / same-origin requests without an Origin header
  if (!origin) return true;

  const normalized = normalizeOrigin(origin);
  const allowedOrigins = getAllowedOrigins();
  if (allowedOrigins.includes(normalized)) {
    return true;
  }

  // Allow any localhost/127.0.0.1 port only in non-production environments
  if (env.NODE_ENV !== 'production') {
    if (/^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(normalized)) {
      return true;
    }
  }

  return false;
}

export const corsOriginValidator = (
  origin: string | undefined,
  callback: (err: Error | null, allow?: boolean) => void
): void => {
  if (isOriginAllowed(origin)) {
    return callback(null, true);
  }
  return callback(new Error(`CORS policy: Origin ${origin} is not allowed`), false);
};
