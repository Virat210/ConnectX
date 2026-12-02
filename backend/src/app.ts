import express, { Request, Response, NextFunction } from 'express';
import cors from 'cors';
import helmet from 'helmet';
import cookieParser from 'cookie-parser';
import path from 'path';
import fs from 'fs';
import { env } from './config/env';
import { corsOriginValidator } from './config/cors';
import { apiLimiter } from './middleware/rateLimiter';
import { errorHandler } from './middleware/errorHandler';
import { connectDB, getDBStatus } from './config/db';
import { logger } from './utils/logger';

import authRoutes from './routes/auth.routes';
import meetingRoutes from './routes/meeting.routes';
import userRoutes from './routes/user.routes';
import supportRoutes from './routes/support.routes';
import adminRoutes from './routes/admin.routes';
import webrtcRoutes from './routes/webrtc.routes';

const app = express();

// Trust reverse proxy (essential for Render and rate limiter client IP detection)
app.set('trust proxy', 1);

// ==============================================================================
// 1. SECURITY & CORS MIDDLEWARE
// ==============================================================================
app.use(
  helmet({
    contentSecurityPolicy: false, // Allow WebRTC, inline scripts, and media streams
    crossOriginEmbedderPolicy: false,
  })
);

const corsOptions: cors.CorsOptions = {
  origin: corsOriginValidator,
  credentials: true,
  methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization', 'X-Requested-With'],
  optionsSuccessStatus: 204,
};

app.use(cors(corsOptions));
app.options('*', cors(corsOptions));

// ==============================================================================
// 2. JSON & BODY PARSER MIDDLEWARE
// ==============================================================================
app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true, limit: '10mb' }));
app.use(cookieParser());

// Health Check (mounted before DB gate so platform uptime probes stay responsive and report DB state)
app.get(['/api/health', '/health'], async (_req: Request, res: Response) => {
  try {
    await connectDB();
  } catch {
    // Reported below via getDBStatus()
  }
  const dbStatus = getDBStatus();
  res.status(200).json({
    status: dbStatus.connected ? 'healthy' : 'degraded',
    timestamp: new Date().toISOString(),
    uptime: process.uptime(),
    environment: env.NODE_ENV,
    database: dbStatus,
    serverless: process.env.VERCEL === '1',
  });
});

// Global API rate limiting
app.use('/api', apiLimiter);

// Database check exclusively for /api routes (fails with 503 if MongoDB is unavailable)
app.use('/api', async (_req: Request, _res: Response, next: NextFunction) => {
  try {
    await connectDB();
    next();
  } catch (err) {
    next(err);
  }
});

// ==============================================================================
// 3. API ROUTES (All prefixed with /api/*)
// ==============================================================================
// REST API Route Mounts
app.use('/api/auth', authRoutes);
app.use('/api/meetings', meetingRoutes);
app.use('/api/users', userRoutes);
app.use('/api/support', supportRoutes);
app.use('/api/admin', adminRoutes);
app.use('/api/webrtc', webrtcRoutes);

// ==============================================================================
// 4. SOCKET.IO (Handled through HTTP server in server.ts)
// Note: Handled by server.listen in server.ts; /socket.io requests bypass frontend.
// ==============================================================================

// ==============================================================================
// 5. STATIC FRONTEND ASSETS & SPA FALLBACK
// ==============================================================================
// Deterministic frontend dist path resolution (robust for Docker /app, root cwd, or relative)
const getClientDistPath = (): string => {
  const rootDist = path.resolve(process.cwd(), 'dist');
  if (fs.existsSync(path.join(rootDist, 'index.html'))) {
    return rootDist;
  }
  const appDist = path.resolve('/app/dist');
  if (fs.existsSync(path.join(appDist, 'index.html'))) {
    return appDist;
  }
  const relativeDist = path.resolve(__dirname, '../../dist');
  if (fs.existsSync(path.join(relativeDist, 'index.html'))) {
    return relativeDist;
  }
  return rootDist;
};

const clientDistPath = getClientDistPath();
const indexHtmlPath = path.join(clientDistPath, 'index.html');

logger.info(`Frontend dist located and served from: ${clientDistPath} (index.html exists: ${fs.existsSync(indexHtmlPath)})`);

// 1. Serve static assets (.js, .css, images, fonts, etc.)
app.use(express.static(clientDistPath));

// 2. Explicit root route: GET / returns dist/index.html
app.get('/', (_req: Request, res: Response) => {
  res.sendFile(indexHtmlPath);
});

// 3. SPA Fallback for non-API GET requests (Express 4 & 5 compatible middleware)
app.use((req: Request, res: Response, next: NextFunction) => {
  // Only handle GET requests for SPA navigation
  if (req.method !== 'GET') {
    return next();
  }

  // Never intercept API endpoints or Socket.IO signaling
  if (req.path.startsWith('/api/') || req.path === '/api') {
    return next();
  }

  if (req.path.startsWith('/socket.io')) {
    return next();
  }

  // Let missing static asset files fall through to 404 instead of returning HTML
  if (/\.(js|css|png|jpg|jpeg|gif|svg|ico|json|woff|woff2|ttf|eot|map|webp|avif)$/i.test(req.path)) {
    return next();
  }

  return res.sendFile(indexHtmlPath);
});

// ==============================================================================
// 6. JSON 404 HANDLER
// Reached only after API routes, static files, and SPA fallback have had their chance
// ==============================================================================
app.use((req: Request, res: Response) => {
  res.status(404).json({
    success: false,
    message: `Resource not found: ${req.method} ${req.originalUrl}`,
    code: 'NOT_FOUND',
  });
});

// Centralized error handler
app.use(errorHandler);

export default app;
