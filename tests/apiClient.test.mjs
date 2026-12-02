import test from 'node:test';
import assert from 'node:assert/strict';

// Minimal browser globals shim for testing src/utils/api.js
const storage = new Map();
globalThis.localStorage = {
  getItem: (k) => (storage.has(k) ? storage.get(k) : null),
  setItem: (k, v) => storage.set(k, String(v)),
  removeItem: (k) => storage.delete(k),
  clear: () => storage.clear(),
};

const dispatchedEvents = [];
globalThis.window = {
  location: { origin: 'https://connectx.vercel.app' },
  dispatchEvent: (ev) => dispatchedEvents.push(ev.type),
};
globalThis.CustomEvent = class CustomEvent {
  constructor(type) {
    this.type = type;
  }
};

// Provide import.meta.env shim via dynamic module load or global hook?
// Note: Vite's import.meta.env is undefined in plain Node, so we verify api.js syntax & behavior by patching import.meta.env via loader or reading.
import fs from 'node:fs';
import path from 'node:path';

function loadApiModule(fetchImpl) {
  let source = fs.readFileSync(path.resolve('src/utils/api.js'), 'utf8');
  source = source.replace(/import\.meta\.env/g, '({ VITE_API_URL: "https://api.example.com" })');
  source = source.replace(/export const /g, 'const ');
  source += '\nreturn { authApi, meetingApi, supportApi, adminApi, webrtcApi };';
  const fn = new Function('fetch', 'localStorage', 'window', 'CustomEvent', source);
  return fn(fetchImpl, globalThis.localStorage, globalThis.window, globalThis.CustomEvent);
}

test('Frontend api.js does not send stale Authorization token on login or register', async () => {
  localStorage.setItem('connectx_token', 'stale-invalid-token');
  const seenAuthHeaders = [];

  const mockFetch = async (url, init) => {
    seenAuthHeaders.push({ url, auth: init.headers['Authorization'] || null, credentials: init.credentials });
    return new Response(
      JSON.stringify({
        success: true,
        data: { user: { id: '1', email: 'test@example.com' }, tokens: { accessToken: 'fresh-token' } },
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    );
  };

  const { authApi } = loadApiModule(mockFetch);
  await authApi.login('  TEST@EXAMPLE.COM ', 'Password123!');
  await authApi.register(' Test User ', ' NEW@EXAMPLE.COM ', 'Password123!');

  assert.equal(seenAuthHeaders[0].auth, null);
  assert.equal(seenAuthHeaders[0].credentials, 'include');
  assert.equal(seenAuthHeaders[1].auth, null);
  assert.equal(localStorage.getItem('connectx_token'), 'fresh-token');
});

test('Frontend api.js refreshes expired token once on 401 and retries request', async () => {
  localStorage.setItem('connectx_token', 'expired-token');
  let callCount = 0;

  const mockFetch = async (url, init) => {
    callCount++;
    if (url.endsWith('/api/auth/me') && callCount === 1) {
      return new Response(JSON.stringify({ success: false, message: 'Expired', code: 'TOKEN_EXPIRED' }), {
        status: 401,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (url.endsWith('/api/auth/refresh')) {
      assert.equal(init.headers?.['Authorization'], undefined);
      return new Response(
        JSON.stringify({ success: true, data: { accessToken: 'refreshed-token', user: { id: '1', email: 'u@e.com' } } }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    if (url.endsWith('/api/auth/me')) {
      assert.equal(init.headers['Authorization'], 'Bearer refreshed-token');
      return new Response(JSON.stringify({ success: true, data: { user: { id: '1', email: 'u@e.com' } } }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    throw new Error(`Unexpected url: ${url}`);
  };

  const { authApi } = loadApiModule(mockFetch);
  const user = await authApi.getMe();
  assert.equal(user.email, 'u@e.com');
  assert.equal(localStorage.getItem('connectx_token'), 'refreshed-token');
});

test('Frontend api.js distinguishes 403, 409, 422, 429, 500, non-JSON 502, and network errors', async () => {
  const cases = [
    { status: 403, body: { message: 'Your account has been suspended. Please contact support.', code: 'ACCOUNT_SUSPENDED' } },
    { status: 409, body: { message: 'An account with this email already exists. Please sign in instead.', code: 'EMAIL_ALREADY_EXISTS' } },
    { status: 422, body: { errors: [{ message: 'Validation failed' }] } },
    { status: 429, body: {} },
    { status: 500, body: { message: 'Internal server error.' } },
  ];

  for (const c of cases) {
    const { authApi } = loadApiModule(async () =>
      new Response(JSON.stringify(c.body), { status: c.status, headers: { 'Content-Type': 'application/json' } })
    );
    await assert.rejects(
      () => authApi.login('a@b.com', 'Password123!'),
      (err) => err.status === c.status && typeof err.message === 'string' && err.message.length > 0
    );
  }

  // Non-JSON HTML 502 response
  const { authApi: htmlApi } = loadApiModule(async () =>
    new Response('<html><body>502 Bad Gateway</body></html>', { status: 502, headers: { 'Content-Type': 'text/html' } })
  );
  await assert.rejects(
    () => htmlApi.login('a@b.com', 'Password123!'),
    (err) => err.status === 502 && !err.message.includes('<html>')
  );

  // Network failure
  const { authApi: netApi } = loadApiModule(async () => {
    const e = new TypeError('Failed to fetch');
    throw e;
  });
  await assert.rejects(
    () => netApi.login('a@b.com', 'Password123!'),
    (err) => err.code === 'NETWORK_ERROR'
  );
});
