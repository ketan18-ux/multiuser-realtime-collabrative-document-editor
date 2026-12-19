import { apiRequest } from './api.js';
import {
  cacheDocument,
  cacheDocuments,
  getCachedDocument,
  getCachedDocuments,
  removeCachedDocument,
} from '../storage/indexedDB.js';

export const documentService = {
  async list({ search = '', userId = null, signal } = {}) {
    const params = new URLSearchParams();
    if (search.trim()) params.set('search', search.trim());
    const query = params.toString() ? `?${params.toString()}` : '';
    const data = await apiRequest(`/api/documents${query}`, { signal });
    const documents = data?.documents ?? [];
    if (!search.trim()) {
      await cacheDocuments(documents).catch(() => {});
    }
    return documents;
  },

  async getCachedList(userId) {
    return getCachedDocuments(userId).catch(() => []);
  },

  async create({ title, content = '' } = {}) {
    const body = {};
    if (title !== undefined) body.title = title;
    if (content !== undefined) body.content = content;
    const data = await apiRequest('/api/documents', {
      method: 'POST',
      body,
    });
    if (data?.document) {
      await cacheDocument(data.document).catch(() => {});
    }
    return data.document;
  },

  async getById(id, { signal } = {}) {
    const data = await apiRequest(`/api/documents/${encodeURIComponent(id)}`, { signal });
    if (data?.document) {
      await cacheDocument(data.document).catch(() => {});
    }
    return data.document;
  },

  async getCachedById(id) {
    return getCachedDocument(id).catch(() => null);
  },

  async save(id, { title, content, ops }) {
    const body = { title, content };
    if (Array.isArray(ops) && ops.length > 0) {
      body.ops = ops;
    }
    const data = await apiRequest(`/api/documents/${encodeURIComponent(id)}`, {
      method: 'PUT',
      body,
    });
    if (data?.document) {
      await cacheDocument(data.document).catch(() => {});
    }
    return data.document;
  },

  async patch(id, changes) {
    const data = await apiRequest(`/api/documents/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: changes,
    });
    if (data?.document) {
      await cacheDocument(data.document).catch(() => {});
    }
    return data.document;
  },

  async rename(id, title) {
    return this.patch(id, { title });
  },

  async remove(id) {
    await apiRequest(`/api/documents/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
    await removeCachedDocument(id).catch(() => {});
  },

  async listMembers(id) {
    const data = await apiRequest(`/api/documents/${encodeURIComponent(id)}/members`);
    return data?.members ?? [];
  },

  async addMember(id, { email, permissionLevel = 'edit' }) {
    const data = await apiRequest(`/api/documents/${encodeURIComponent(id)}/members`, {
      method: 'POST',
      body: { email, permissionLevel },
    });
    return data?.members ?? [];
  },

  async updateMemberPermission(id, userId, permissionLevel) {
    const data = await apiRequest(
      `/api/documents/${encodeURIComponent(id)}/members/${encodeURIComponent(userId)}`,
      {
        method: 'PATCH',
        body: { permissionLevel },
      },
    );
    return data?.members ?? [];
  },

  async removeMember(id, userId) {
    const data = await apiRequest(
      `/api/documents/${encodeURIComponent(id)}/members/${encodeURIComponent(userId)}`,
      {
        method: 'DELETE',
      },
    );
    return data?.members ?? [];
  },

  async listSnapshots(id) {
    const data = await apiRequest(`/api/documents/${encodeURIComponent(id)}/snapshots`);
    return data?.snapshots ?? [];
  },

  async createSnapshot(id, { label = null } = {}) {
    const data = await apiRequest(`/api/documents/${encodeURIComponent(id)}/snapshots`, {
      method: 'POST',
      body: { label },
    });
    return data?.snapshot ?? null;
  },

  async restoreSnapshot(id, snapshotId) {
    const data = await apiRequest(
      `/api/documents/${encodeURIComponent(id)}/snapshots/${encodeURIComponent(snapshotId)}/restore`,
      {
        method: 'POST',
      },
    );
    if (data?.document) {
      await cacheDocument(data.document).catch(() => {});
    }
    return data.document;
  },
};
