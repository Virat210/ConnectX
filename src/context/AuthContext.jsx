import { createContext, useContext, useState, useEffect, useCallback } from 'react';
import { authApi } from '../utils/api';
import { disconnectSocket } from '../utils/socket';

const AuthContext = createContext();

function clearLocalSession() {
  localStorage.removeItem('connectx_token');
  localStorage.removeItem('connectx_user');
  localStorage.removeItem('connectx_session');
}

export function AuthProvider({ children }) {
  const [user, setUser] = useState(null);
  const [token, setToken] = useState(null);
  const [isAuthenticated, setIsAuthenticated] = useState(false);
  const [loading, setLoading] = useState(true);
  const [sessionChecked, setSessionChecked] = useState(false);

  const clearSessionState = useCallback(() => {
    clearLocalSession();
    setUser(null);
    setToken(null);
    setIsAuthenticated(false);
  }, []);

  const applyAuthenticatedSession = useCallback((authenticatedUser, accessToken) => {
    if (!authenticatedUser) {
      clearSessionState();
      return;
    }
    setUser(authenticatedUser);
    setIsAuthenticated(true);
    setToken(accessToken || localStorage.getItem('connectx_token') || null);
    localStorage.setItem('connectx_user', JSON.stringify(authenticatedUser));
    localStorage.setItem('connectx_session', 'active');
    if (accessToken) {
      localStorage.setItem('connectx_token', accessToken);
    }
  }, [clearSessionState]);

  const verifySession = useCallback(async () => {
    setLoading(true);
    try {
      const remoteUser = await authApi.getMe();
      if (remoteUser) {
        applyAuthenticatedSession(remoteUser, localStorage.getItem('connectx_token'));
        return remoteUser;
      }
      clearSessionState();
      return null;
    } catch {
      clearSessionState();
      return null;
    } finally {
      setSessionChecked(true);
      setLoading(false);
    }
  }, [applyAuthenticatedSession, clearSessionState]);

  // Validate session on mount only when prior session hints exist to avoid unnecessary 401s on public pages
  useEffect(() => {
    const hasToken = Boolean(localStorage.getItem('connectx_token'));
    const hasSessionHint =
      localStorage.getItem('connectx_session') === 'active' ||
      Boolean(localStorage.getItem('connectx_user'));

    if (!hasToken && !hasSessionHint) {
      setLoading(false);
      return;
    }

    verifySession();
  }, [verifySession]);

  // Listen for session expiration triggered by API client refresh failure
  useEffect(() => {
    const handleAuthExpired = () => {
      clearSessionState();
      setSessionChecked(true);
      setLoading(false);
    };

    window.addEventListener('connectx:auth-expired', handleAuthExpired);
    return () => window.removeEventListener('connectx:auth-expired', handleAuthExpired);
  }, [clearSessionState]);

  const login = async (email, password, rememberMe = true) => {
    const data = await authApi.login(email, password, rememberMe);
    if (!data?.user) {
      throw new Error('Authentication failed: invalid server response.');
    }
    applyAuthenticatedSession(data.user, data.tokens?.accessToken);
    setSessionChecked(true);
    return data.user;
  };

  const signup = async (fullName, email, password) => {
    const data = await authApi.register(fullName, email, password);
    if (!data?.user) {
      throw new Error('Registration failed: invalid server response.');
    }
    applyAuthenticatedSession(data.user, data.tokens?.accessToken);
    setSessionChecked(true);
    return data.user;
  };

  const logout = async () => {
    try {
      await authApi.logout();
    } catch (e) {
      console.warn('Error during logout:', e.message);
    } finally {
      clearSessionState();
      setSessionChecked(true);
      disconnectSocket();
    }
  };

  const updateProfile = async (updatedData) => {
    const remoteUpdated = await authApi.updateProfile(updatedData);
    if (remoteUpdated) {
      setUser((prev) => {
        const nextUser = { ...(prev || {}), ...remoteUpdated };
        localStorage.setItem('connectx_user', JSON.stringify(nextUser));
        return nextUser;
      });
    }
    return remoteUpdated;
  };

  return (
    <AuthContext.Provider
      value={{
        user,
        token,
        isAuthenticated,
        loading,
        sessionChecked,
        verifySession,
        login,
        signup,
        logout,
        updateProfile,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return context;
}
