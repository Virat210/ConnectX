import { Request, Response, NextFunction } from 'express';
import { env } from '../config/env';
import { logger } from '../utils/logger';

export function errorHandler(
  err: any,
  req: Request,
  res: Response,
  _next: NextFunction
): void {
  // Handle MongoDB duplicate key error (e.g. concurrent duplicate email registration)
  if (err?.code === 11000 || err?.cause?.code === 11000) {
    res.status(409).json({
      success: false,
      message: 'An account with this email already exists. Please sign in instead.',
      code: 'EMAIL_ALREADY_EXISTS',
    });
    return;
  }

  // Handle CORS rejection cleanly
  if (typeof err?.message === 'string' && err.message.startsWith('CORS policy:')) {
    res.status(403).json({
      success: false,
      message: err.message,
      code: 'CORS_NOT_ALLOWED',
    });
    return;
  }

  // Handle MongoDB unavailability / selection timeouts
  const isDbError =
    err?.code === 'DATABASE_UNAVAILABLE' ||
    err?.name === 'MongooseServerSelectionError' ||
    err?.name === 'MongoNetworkError' ||
    err?.name === 'MongoServerSelectionError';

  const status = isDbError ? 503 : err?.status || err?.statusCode || 500;
  const code = isDbError ? 'DATABASE_UNAVAILABLE' : err?.code || 'INTERNAL_SERVER_ERROR';
  const rawMessage = err?.message || 'An unexpected internal error occurred.';

  logger.error(`Error handling ${req.method} ${req.url}: ${rawMessage}`, {
    status,
    code,
    stack: env.NODE_ENV !== 'production' ? err?.stack : undefined,
  });

  const safeMessage =
    env.NODE_ENV === 'production' && status === 500
      ? 'Internal server error.'
      : rawMessage;

  res.status(status).json({
    success: false,
    message: safeMessage,
    code,
  });
}
