import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { authService } from '../services/authService.js';
import { userService } from '../services/userService.js';
import { getPreference, setPreference } from '../storage/indexedDB.js';

const AuthContext = createContext(null);
const CACHED_USER_KEY = 'authenticated_user';

export function AuthProvider({ children }) {
  const [user, setUser] = useState(null);
  const [loading, setLoading] = useState(true);

  const persistCachedUser = useCallback(async (nextUser) => {
    try {
      await setPreference(CACHED_USER_KEY, nextUser ?? null);
    } catch {
      // Ignore IndexedDB errors in restricted contexts
    }
  }, []);

  const refreshSession = useCallback(async () => {
    try {
      const data = await authService.getCurrentSession();
      const currentUser = data?.user ?? null;
      setUser(currentUser);
      await persistCachedUser(currentUser);
      return currentUser;
    } catch (error) {
      // If the request failed purely because the network/server is unreachable (offline reload),
      // restore the last authenticated user from IndexedDB so offline document recovery works.
      if (error?.status === 0 || error?.code === 'NETWORK_ERROR') {
        const cachedUser = await getPreference(CACHED_USER_KEY, null);
        if (cachedUser) {
          setUser(cachedUser);
          return cachedUser;
        }
      } else {
        await persistCachedUser(null);
      }
      setUser(null);
      return null;
    } finally {
      setLoading(false);
    }
  }, [persistCachedUser]);

  useEffect(() => {
    refreshSession();
  }, [refreshSession]);

  const register = useCallback(
    async (payload) => {
      const data = await authService.register(payload);
      setUser(data.user);
      await persistCachedUser(data.user);
      return data.user;
    },
    [persistCachedUser],
  );

  const login = useCallback(
    async (payload) => {
      const data = await authService.login(payload);
      setUser(data.user);
      await persistCachedUser(data.user);
      return data.user;
    },
    [persistCachedUser],
  );

  const logout = useCallback(async () => {
    try {
      await authService.logout();
    } finally {
      await persistCachedUser(null);
      setUser(null);
    }
  }, [persistCachedUser]);

  const updateProfile = useCallback(
    async (payload) => {
      const updatedUser = await userService.updateProfile(payload);
      setUser(updatedUser);
      await persistCachedUser(updatedUser);
      return updatedUser;
    },
    [persistCachedUser],
  );

  const value = useMemo(
    () => ({
      user,
      loading,
      isAuthenticated: Boolean(user),
      register,
      login,
      logout,
      updateProfile,
      refreshSession,
    }),
    [user, loading, register, login, logout, updateProfile, refreshSession],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return context;
}
