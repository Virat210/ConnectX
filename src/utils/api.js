const rawBaseUrl = import.meta.env.VITE_API_URL || '';
const BASE_URL = rawBaseUrl.replace(/\/+$/, '');

const PUBLIC_AUTH_ENDPOINTS = new Set([
  '/api/auth/login',
  '/api/auth/register',
  '/api/auth/refresh',
  '/api/support',
]);

let refreshPromise = null;
let inFlightGetMePromise = null;

function clearStoredAuth() {
  localStorage.removeItem('connectx_token');
  localStorage.removeItem('connectx_user');
  localStorage.removeItem('connectx_session');
}

function notifyAuthExpired() {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('connectx:auth-expired'));
  }
}

async function parseResponseBody(response) {
  const contentType = response.headers.get('content-type') || '';
  const rawText = await response.text().catch(() => '');
  if (!rawText) {
    return { data: {}, rawText: '' };
  }

  if (contentType.includes('application/json') || rawText.trim().startsWith('{') || rawText.trim().startsWith('[')) {
    try {
      return { data: JSON.parse(rawText), rawText };
    } catch {
      return { data: {}, rawText };
    }
  }

  return { data: {}, rawText };
}

function buildStatusMessage(status, data, rawText) {
  if (data?.message && !(status === 500 && data.message === 'Internal server error.')) {
    return data.message;
  }

  switch (status) {
    case 400:
    case 422:
      return data?.errors?.[0]?.message || data?.message || 'Please check your input and try again.';
    case 401:
      return data?.message || 'Your session has expired or your credentials are invalid. Please sign in again.';
    case 403:
      return data?.message || 'Access denied. You do not have permission to perform this action.';
    case 409:
      return data?.message || 'An account with this email already exists. Please sign in instead.';
    case 429:
      return data?.message || 'Too many attempts. Please wait a few minutes and try again.';
    case 500:
      return 'Server encountered an unexpected error. Please try again shortly.';
    case 502:
    case 503:
    case 504:
      return data?.message || 'The server or database is temporarily unavailable. Please try again in a moment.';
    default: {
      const snippet = rawText && !rawText.trim().startsWith('<') ? rawText.trim().slice(0, 140) : '';
      return snippet || `Request failed with status ${status}.`;
    }
  }
}

async function refreshAccessToken() {
  if (refreshPromise) {
    return refreshPromise;
  }

  refreshPromise = (async () => {
    try {
      const response = await fetch(`${BASE_URL}/api/auth/refresh`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
      });

      const { data } = await parseResponseBody(response);
      if (!response.ok || !data?.data?.accessToken) {
        clearStoredAuth();
        notifyAuthExpired();
        return null;
      }

      localStorage.setItem('connectx_token', data.data.accessToken);
      localStorage.setItem('connectx_session', 'active');
      if (data.data.user) {
        localStorage.setItem('connectx_user', JSON.stringify(data.data.user));
      }
      return data.data.accessToken;
    } catch {
      return null;
    } finally {
      refreshPromise = null;
    }
  })();

  return refreshPromise;
}

async function request(endpoint, options = {}) {
  const formattedEndpoint = endpoint.startsWith('/') ? endpoint : `/${endpoint}`;
  const isPublicEndpoint = options.skipAuth || PUBLIC_AUTH_ENDPOINTS.has(formattedEndpoint);

  const headers = {
    'Content-Type': 'application/json',
    ...(options.headers || {}),
  };

  if (!isPublicEndpoint) {
    const token = localStorage.getItem('connectx_token');
    if (token) {
      headers['Authorization'] = `Bearer ${token}`;
    }
  } else {
    delete headers['Authorization'];
  }

  let response;
  try {
    response = await fetch(`${BASE_URL}${formattedEndpoint}`, {
      method: options.method || 'GET',
      body: options.body,
      headers,
      credentials: 'include',
      signal: options.signal,
    });
  } catch (err) {
    const targetHost = BASE_URL || window.location.origin;
    const netError = new Error(
      err.message === 'Failed to fetch' || err.name === 'TypeError'
        ? `Unable to reach the ConnectX server at ${targetHost}. Please check your connection or try again shortly.`
        : err.message || 'Network request failed.'
    );
    netError.code = 'NETWORK_ERROR';
    netError.details = err;
    throw netError;
  }

  const { data, rawText } = await parseResponseBody(response);

  // Attempt silent refresh once on 401 for authenticated requests
  if (response.status === 401 && !isPublicEndpoint && !options._retry && formattedEndpoint !== '/api/auth/logout') {
    const newToken = await refreshAccessToken();
    if (newToken) {
      return request(formattedEndpoint, { ...options, _retry: true });
    }
    clearStoredAuth();
    notifyAuthExpired();
  }

  if (!response.ok) {
    const error = new Error(buildStatusMessage(response.status, data, rawText));
    error.code = data?.code || (response.status === 503 ? 'DATABASE_UNAVAILABLE' : 'HTTP_ERROR');
    error.status = response.status;
    error.validationErrors = data?.errors;
    error.details = data;
    throw error;
  }

  return data;
}

export const authApi = {
  async register(fullName, email, password) {
    const normalizedEmail = String(email || '').trim().toLowerCase();
    const trimmedName = String(fullName || '').trim();

    const res = await request('/api/auth/register', {
      method: 'POST',
      skipAuth: true,
      body: JSON.stringify({ fullName: trimmedName, email: normalizedEmail, password }),
    });

    if (res.data?.tokens?.accessToken) {
      localStorage.setItem('connectx_token', res.data.tokens.accessToken);
      localStorage.setItem('connectx_session', 'active');
    }
    if (res.data?.user) {
      localStorage.setItem('connectx_user', JSON.stringify(res.data.user));
    }
    return res.data;
  },

  async login(email, password, rememberMe = true) {
    const normalizedEmail = String(email || '').trim().toLowerCase();

    const res = await request('/api/auth/login', {
      method: 'POST',
      skipAuth: true,
      body: JSON.stringify({ email: normalizedEmail, password, rememberMe }),
    });

    if (res.data?.tokens?.accessToken) {
      localStorage.setItem('connectx_token', res.data.tokens.accessToken);
      localStorage.setItem('connectx_session', 'active');
    }
    if (res.data?.user) {
      localStorage.setItem('connectx_user', JSON.stringify(res.data.user));
    }
    return res.data;
  },

  async logout() {
    try {
      await request('/api/auth/logout', { method: 'POST', skipAuth: true });
    } finally {
      clearStoredAuth();
    }
  },

  async getMe() {
    if (inFlightGetMePromise) {
      return inFlightGetMePromise;
    }

    inFlightGetMePromise = (async () => {
      try {
        const res = await request('/api/auth/me');
        return res.data?.user || null;
      } finally {
        inFlightGetMePromise = null;
      }
    })();

    return inFlightGetMePromise;
  },

  async refreshSession() {
    return refreshAccessToken();
  },

  async updateProfile(profileData) {
    const res = await request('/api/users/me', {
      method: 'PATCH',
      body: JSON.stringify(profileData),
    });
    return res.data?.user;
  },

  async updatePassword(currentPassword, newPassword) {
    return request('/api/users/me/password', {
      method: 'PATCH',
      body: JSON.stringify({ currentPassword, newPassword }),
    });
  },

  async getNotifications() {
    const res = await request('/api/users/me/notifications');
    return res.data?.notifications || [];
  },

  async markNotificationsRead() {
    return request('/api/users/me/notifications/read', {
      method: 'PATCH',
    });
  },

  async deleteAccount() {
    const res = await request('/api/users/me', {
      method: 'DELETE',
    });
    clearStoredAuth();
    return res;
  },
};

export const meetingApi = {
  async create(data) {
    const res = await request('/api/meetings', {
      method: 'POST',
      body: JSON.stringify(data),
    });
    return res.data?.meeting;
  },

  async get(meetingId) {
    const res = await request(`/api/meetings/${meetingId}`);
    return res.data?.meeting;
  },

  async list() {
    const res = await request('/api/meetings');
    return res.data;
  },

  async end(meetingId) {
    return request(`/api/meetings/${meetingId}/end`, {
      method: 'POST',
    });
  },
};

export const supportApi = {
  async submit(data) {
    return request('/api/support', {
      method: 'POST',
      skipAuth: true,
      body: JSON.stringify(data),
    });
  },
};

export const adminApi = {
  async getUsers() {
    const res = await request('/api/admin/users');
    return res.data?.users || [];
  },

  async toggleStatus(userId) {
    const res = await request(`/api/admin/users/${userId}/status`, {
      method: 'PATCH',
    });
    return res.data;
  },

  async getAnalytics() {
    const res = await request('/api/admin/analytics');
    return res.data;
  },
};

export const webrtcApi = {
  async getIceServers() {
    try {
      const res = await request('/api/webrtc/ice-servers');
      return res.data?.iceServers || null;
    } catch (e) {
      console.warn('Could not fetch dynamic ICE servers, using fallback STUN:', e.message);
      return null;
    }
  },
};
