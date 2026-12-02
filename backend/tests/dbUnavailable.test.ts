import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import mongoose from 'mongoose';

process.env.NODE_ENV = 'production';
process.env.MONGODB_URI = '';
process.env.JWT_SECRET = 'test_jwt_access_secret_key_at_least_32_chars';
process.env.JWT_REFRESH_SECRET = 'test_jwt_refresh_secret_key_at_least_32_chars';
process.env.FRONTEND_URL = 'https://connectx.vercel.app';

import type { Express } from 'express';

let app: Express;
let server: http.Server;
let baseUrl: string;

test.before(async () => {
  ({ default: app } = await import('../src/app'));
  if (mongoose.connection.readyState !== 0) {
    await mongoose.disconnect();
  }
  await new Promise<void>((resolve) => {
    server = app.listen(0, '127.0.0.1', () => {
      const addr = server.address() as any;
      baseUrl = `http://127.0.0.1:${addr.port}`;
      resolve();
    });
  });
});

test.after(async () => {
  if (server) {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('17. Production refuses local MongoDB fallback and returns 503 when MongoDB is unavailable', async () => {
  const healthRes = await fetch(`${baseUrl}/api/health`);
  assert.equal(healthRes.status, 200);
  const healthBody = await healthRes.json();
  assert.equal(healthBody.status, 'degraded');
  assert.equal(healthBody.database.connected, false);

  const registerRes = await fetch(`${baseUrl}/api/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      fullName: 'No DB User',
      email: 'nodb@example.com',
      password: 'Password123!',
    }),
  });
  const registerBody = await registerRes.json();
  assert.equal(registerRes.status, 503);
  assert.equal(registerBody.code, 'DATABASE_UNAVAILABLE');

  const loginRes = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      email: 'nodb@example.com',
      password: 'Password123!',
    }),
  });
  const loginBody = await loginRes.json();
  assert.equal(loginRes.status, 503);
  assert.equal(loginBody.code, 'DATABASE_UNAVAILABLE');
});
