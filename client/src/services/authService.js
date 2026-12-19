import { apiRequest } from './api.js';
import { clearAllCachedDocuments } from '../storage/indexedDB.js';

export const authService = {
  async register({ name, email, password }) {
    return apiRequest('/api/auth/register', {
      method: 'POST',
      body: { name, email, password },
    });
  },

  async login({ email, password, remember = false }) {
    return apiRequest('/api/auth/login', {
      method: 'POST',
      body: { email, password, remember },
    });
  },

  async logout() {
    try {
      await apiRequest('/api/auth/logout', { method: 'POST' });
    } finally {
      await clearAllCachedDocuments().catch(() => {});
    }
  },

  async getCurrentSession() {
    return apiRequest('/api/auth/me');
  },
};
