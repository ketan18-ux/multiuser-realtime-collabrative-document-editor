import { apiRequest } from './api.js';

export const userService = {
  async getProfile() {
    const data = await apiRequest('/api/users/me');
    return data.user;
  },

  async updateProfile({ name }) {
    const data = await apiRequest('/api/users/me', {
      method: 'PUT',
      body: { name },
    });
    return data.user;
  },
};
