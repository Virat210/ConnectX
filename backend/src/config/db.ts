import mongoose from 'mongoose';
import { env } from './env';
import { logger } from '../utils/logger';

let connectionPromise: Promise<typeof mongoose> | null = null;

function createDatabaseError(message: string): Error & { status: number; code: string } {
  const err = new Error(message) as Error & { status: number; code: string };
  err.status = 503;
  err.code = 'DATABASE_UNAVAILABLE';
  return err;
}

export function isDBConnected(): boolean {
  return mongoose.connection.readyState === 1;
}

export function getDBStatus() {
  const states: Record<number, string> = {
    0: 'disconnected',
    1: 'connected',
    2: 'connecting',
    3: 'disconnecting',
  };
  const readyState = mongoose.connection.readyState;
  return {
    connected: readyState === 1,
    readyState,
    state: states[readyState] || 'unknown',
    databaseName: mongoose.connection.name || null,
  };
}

export async function connectDB(): Promise<void> {
  if (env.NODE_ENV === 'production') {
    if (!env.MONGODB_URI || /127\.0\.0\.1|localhost/i.test(env.MONGODB_URI)) {
      throw createDatabaseError(
        'Database is not configured for production. Please configure MONGODB_URI with MongoDB Atlas.'
      );
    }
  }

  if (!env.MONGODB_URI) {
    throw createDatabaseError('Database connection string (MONGODB_URI) is missing.');
  }

  // Return cached active connection if available
  if (mongoose.connection.readyState === 1) {
    return;
  }

  // Deduplicate concurrent connection attempts
  if (connectionPromise) {
    await connectionPromise;
    return;
  }

  // Handle external connection already in progress without hanging forever on failure
  if (mongoose.connection.readyState === 2) {
    await new Promise<void>((resolve, reject) => {
      const cleanup = () => {
        mongoose.connection.off('connected', onConnected);
        mongoose.connection.off('error', onError);
        mongoose.connection.off('disconnected', onDisconnected);
      };
      const onConnected = () => {
        cleanup();
        resolve();
      };
      const onError = (err: Error) => {
        cleanup();
        reject(createDatabaseError(`Database connection failed: ${err.message}`));
      };
      const onDisconnected = () => {
        cleanup();
        reject(createDatabaseError('Database disconnected before completing connection.'));
      };
      mongoose.connection.once('connected', onConnected);
      mongoose.connection.once('error', onError);
      mongoose.connection.once('disconnected', onDisconnected);
    });
    return;
  }

  try {
    mongoose.set('strictQuery', true);
    connectionPromise = mongoose.connect(env.MONGODB_URI, {
      serverSelectionTimeoutMS: 5000,
      connectTimeoutMS: 5000,
      socketTimeoutMS: 45000,
    });
    await connectionPromise;

    // Mask credentials in log output for production security
    const sanitizedUri = env.MONGODB_URI.replace(/:([^:@]+)@/, ':****@');
    logger.info('Connected to MongoDB database successfully', {
      uri: sanitizedUri,
      dbName: mongoose.connection.name,
    });
  } catch (error: any) {
    logger.error('Failed to connect to MongoDB', { error: error.message });
    throw createDatabaseError(
      'Unable to connect to the database right now. Please try again shortly.'
    );
  } finally {
    connectionPromise = null;
  }
}

mongoose.connection.on('disconnected', () => {
  logger.warn('MongoDB disconnected.');
});

mongoose.connection.on('error', (err) => {
  logger.error('MongoDB connection error:', { error: err.message });
});
