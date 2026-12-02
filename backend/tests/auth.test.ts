import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import mongoose from 'mongoose';

const TEST_DB_NAME = `connectx_auth_test_${Date.now()}`;
process.env.NODE_ENV = 'test';
process.env.MONGODB_URI = `mongodb://127.0.0.1:27017/${TEST_DB_NAME}`;
process.env.JWT_SECRET = 'test_jwt_access_secret_key_at_least_32_chars';
process.env.JWT_REFRESH_SECRET = 'test_jwt_refresh_secret_key_at_least_32_chars';
process.env.FRONTEND_URL = 'https://connectx.vercel.app';

// Dynamic imports inside test.before after setting env variables so dotenv/env.ts sees test env
import type { Express } from 'express';
import jwt from 'jsonwebtoken';

let app: Express;
let User: typeof import('../src/models/User').User;
let connectDB: typeof import('../src/config/db').connectDB;
let server: http.Server;
let baseUrl: string;

function extractCookies(res: Response): string {
  const getSetCookie = (res.headers as any).getSetCookie;
  const rawCookies: string[] = typeof getSetCookie === 'function' ? getSetCookie.call(res.headers) : [];
  if (rawCookies.length === 0) {
    const single = res.headers.get('set-cookie');
    if (single) rawCookies.push(single);
  }
  return rawCookies.map((c) => c.split(';')[0]).join('; ');
}

test.before(async () => {
  ({ default: app } = await import('../src/app'));
  ({ User } = await import('../src/models/User'));
  ({ connectDB } = await import('../src/config/db'));

  await connectDB();
  await User.syncIndexes();
  await new Promise<void>((resolve) => {
    server = app.listen(0, '127.0.0.1', () => {
      const addr = server.address() as any;
      baseUrl = `http://127.0.0.1:${addr.port}`;
      resolve();
    });
  });
});

test.after(async () => {
  if (mongoose.connection.readyState === 1 && mongoose.connection.name === TEST_DB_NAME) {
    await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  }
  if (server) {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('1. Register a completely new email -> 201 with normalized email, cookies, and no passwordHash', async () => {
  const res = await fetch(`${baseUrl}/api/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      fullName: 'Alice Tester',
      email: 'alice.tester@example.com',
      password: 'Password123!',
    }),
  });
  const body = await res.json();
  assert.equal(res.status, 201);
  assert.equal(body.success, true);
  assert.equal(body.message, 'Your ConnectX account has been created successfully!');
  assert.equal(body.data.user.email, 'alice.tester@example.com');
  assert.equal(body.data.user.passwordHash, undefined);
  assert.ok(body.data.tokens.accessToken);
  assert.ok(body.data.tokens.refreshToken);

  const cookies = extractCookies(res);
  assert.match(cookies, /access_token=/);
  assert.match(cookies, /refresh_token=/);

  const dbUser = await User.findOne({ email: 'alice.tester@example.com' });
  assert.ok(dbUser);
  assert.notEqual(dbUser.passwordHash, 'Password123!');
  assert.ok(dbUser.passwordHash.startsWith('$2'));
});

test('2. Register the same email again -> 409 Conflict with required message', async () => {
  const res = await fetch(`${baseUrl}/api/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      fullName: 'Alice Duplicate',
      email: 'alice.tester@example.com',
      password: 'Password123!',
    }),
  });
  const body = await res.json();
  assert.equal(res.status, 409);
  assert.equal(body.success, false);
  assert.equal(body.code, 'EMAIL_ALREADY_EXISTS');
  assert.equal(body.message, 'An account with this email already exists. Please sign in instead.');
});

test('2b. Concurrent duplicate registration requests -> exactly one 201 and one 409', async () => {
  const payload = JSON.stringify({
    fullName: 'Concurrent User',
    email: 'concurrent@example.com',
    password: 'Password123!',
  });

  const [r1, r2] = await Promise.all([
    fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: payload,
    }),
    fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: payload,
    }),
  ]);

  const statuses = [r1.status, r2.status].sort();
  assert.deepEqual(statuses, [201, 409]);

  const count = await User.countDocuments({ email: 'concurrent@example.com' });
  assert.equal(count, 1);
});

test('3. Register using uppercase email -> normalizes to lowercase and blocks lowercase duplicate', async () => {
  const res = await fetch(`${baseUrl}/api/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      fullName: 'Upper Case',
      email: 'UPPER.CASE@EXAMPLE.COM',
      password: 'Password123!',
    }),
  });
  const body = await res.json();
  assert.equal(res.status, 201);
  assert.equal(body.data.user.email, 'upper.case@example.com');

  const dupRes = await fetch(`${baseUrl}/api/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      fullName: 'Upper Case Again',
      email: 'upper.case@example.com',
      password: 'Password123!',
    }),
  });
  assert.equal(dupRes.status, 409);
});

test('4. Register using surrounding email whitespace -> trims and succeeds', async () => {
  const res = await fetch(`${baseUrl}/api/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      fullName: '  Spaced User  ',
      email: '   spaced.user@example.com   ',
      password: 'Password123!',
    }),
  });
  const body = await res.json();
  assert.equal(res.status, 201);
  assert.equal(body.data.user.email, 'spaced.user@example.com');
  assert.equal(body.data.user.fullName, 'Spaced User');
});

test('5. Register with invalid email -> 400 validation error', async () => {
  const res = await fetch(`${baseUrl}/api/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      fullName: 'Bad Email',
      email: 'not-an-email',
      password: 'Password123!',
    }),
  });
  const body = await res.json();
  assert.equal(res.status, 400);
  assert.equal(body.code, 'VALIDATION_ERROR');
});

test('6. Register with weak password (< 8 chars) -> 400 validation error', async () => {
  const res = await fetch(`${baseUrl}/api/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      fullName: 'Weak Pass',
      email: 'weak.pass@example.com',
      password: 'short',
    }),
  });
  const body = await res.json();
  assert.equal(res.status, 400);
  assert.equal(body.code, 'VALIDATION_ERROR');
});

test('7. Login using correct credentials (with uppercase/whitespace) -> 200, updates lastSeen, sets cookies', async () => {
  const beforeUser = await User.findOne({ email: 'alice.tester@example.com' });
  const beforeLastSeen = beforeUser!.lastSeen.getTime();
  await new Promise((r) => setTimeout(r, 20));

  const res = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      email: '  ALICE.TESTER@EXAMPLE.COM  ',
      password: 'Password123!',
    }),
  });
  const body = await res.json();
  assert.equal(res.status, 200);
  assert.equal(body.success, true);
  assert.equal(body.data.user.email, 'alice.tester@example.com');
  assert.equal(body.data.user.passwordHash, undefined);
  assert.ok(body.data.tokens.accessToken);
  assert.ok(body.data.tokens.refreshToken);
  assert.match(extractCookies(res), /access_token=/);

  const afterUser = await User.findOne({ email: 'alice.tester@example.com' });
  assert.ok(afterUser!.lastSeen.getTime() > beforeLastSeen);
});

test('8. Login using incorrect password -> 401 with required message', async () => {
  const res = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      email: 'alice.tester@example.com',
      password: 'WrongPassword123!',
    }),
  });
  const body = await res.json();
  assert.equal(res.status, 401);
  assert.equal(body.code, 'INVALID_CREDENTIALS');
  assert.equal(body.message, 'Invalid email or password. Please try again.');
});

test('9. Login using unregistered email -> 401 with required message', async () => {
  const res = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      email: 'nobody@example.com',
      password: 'Password123!',
    }),
  });
  const body = await res.json();
  assert.equal(res.status, 401);
  assert.equal(body.code, 'INVALID_CREDENTIALS');
  assert.equal(body.message, 'Invalid email or password. Please try again.');
});

test('10. Login with suspended account -> 403 with required message', async () => {
  await User.create({
    name: 'Blocked',
    fullName: 'Blocked User',
    email: 'blocked@example.com',
    passwordHash: '$2a$10$dummy',
    status: 'Blocked',
  });

  const res = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      email: 'blocked@example.com',
      password: 'Password123!',
    }),
  });
  const body = await res.json();
  assert.equal(res.status, 403);
  assert.equal(body.code, 'ACCOUNT_SUSPENDED');
  assert.equal(body.message, 'Your account has been suspended. Please contact support.');
});

test('11 & 12. Protected routes reject missing and invalid tokens with 401', async () => {
  const noAuth = await fetch(`${baseUrl}/api/auth/me`);
  assert.equal(noAuth.status, 401);

  const badAuth = await fetch(`${baseUrl}/api/meetings`, {
    headers: { Authorization: 'Bearer invalid.jwt.token' },
  });
  assert.equal(badAuth.status, 401);
});

test('13 & 16. Refresh an expired session and restore session via /api/auth/me with cookies', async () => {
  const loginRes = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      email: 'alice.tester@example.com',
      password: 'Password123!',
    }),
  });
  const loginBody = await loginRes.json();
  const cookies = extractCookies(loginRes);

  // Simulate expired access token
  const expiredToken = jwt.sign(
    { userId: loginBody.data.user.id, email: loginBody.data.user.email, role: 'user' },
    process.env.JWT_SECRET!,
    { expiresIn: -10 }
  );

  const expiredRes = await fetch(`${baseUrl}/api/auth/me`, {
    headers: { Authorization: `Bearer ${expiredToken}` },
  });
  assert.equal(expiredRes.status, 401);

  // Refresh using refresh_token cookie
  const refreshRes = await fetch(`${baseUrl}/api/auth/refresh`, {
    method: 'POST',
    headers: { Cookie: cookies },
  });
  const refreshBody = await refreshRes.json();
  assert.equal(refreshRes.status, 200);
  assert.ok(refreshBody.data.accessToken);
  const refreshedCookies = extractCookies(refreshRes);
  assert.match(refreshedCookies, /access_token=/);

  // Restore session using refreshed cookie (browser refresh simulation)
  const meRes = await fetch(`${baseUrl}/api/auth/me`, {
    headers: { Cookie: refreshedCookies },
  });
  const meBody = await meRes.json();
  assert.equal(meRes.status, 200);
  assert.equal(meBody.data.user.email, 'alice.tester@example.com');
});

test('14 & 15. Logout clears cookies and denies subsequent protected access', async () => {
  const logoutRes = await fetch(`${baseUrl}/api/auth/logout`, { method: 'POST' });
  assert.equal(logoutRes.status, 200);
  const setCookieHeader = logoutRes.headers.get('set-cookie') || '';
  assert.match(setCookieHeader, /access_token=;/);

  const meAfterLogout = await fetch(`${baseUrl}/api/auth/me`);
  assert.equal(meAfterLogout.status, 401);
});

test('18 & 19. Explicit CORS allowlist permits configured Vercel origins and blocks unknown origins', async () => {
  const allowedOriginRes = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'OPTIONS',
    headers: {
      Origin: 'https://connectx.vercel.app',
      'Access-Control-Request-Method': 'POST',
    },
  });
  assert.equal(allowedOriginRes.status, 204);
  assert.equal(allowedOriginRes.headers.get('access-control-allow-origin'), 'https://connectx.vercel.app');
  assert.equal(allowedOriginRes.headers.get('access-control-allow-credentials'), 'true');

  const blockedOriginRes = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'OPTIONS',
    headers: {
      Origin: 'https://malicious-site.example.com',
      'Access-Control-Request-Method': 'POST',
    },
  });
  assert.equal(blockedOriginRes.status, 403);
  assert.equal(blockedOriginRes.headers.get('access-control-allow-origin'), null);
});

test('20. SPA fallback serves index.html on direct /login and /signup navigation when dist exists', async () => {
  const loginPageRes = await fetch(`${baseUrl}/login`);
  assert.equal(loginPageRes.status, 200);
  const html = await loginPageRes.text();
  assert.match(html, /<!doctype html>/i);

  const signupPageRes = await fetch(`${baseUrl}/signup`);
  assert.equal(signupPageRes.status, 200);
});
