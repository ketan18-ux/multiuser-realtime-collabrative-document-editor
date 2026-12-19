import { describe, it, expect } from 'vitest';
import {
  cacheDocument,
  cacheDocuments,
  getCachedDocument,
  getCachedDocuments,
  removeCachedDocument,
  clearAllCachedDocuments,
  getPreference,
  setPreference,
} from '../../client/src/storage/indexedDB.js';

describe('IndexedDB browser storage', () => {
  it('caches and retrieves individual documents', async () => {
    const doc = {
      id: 'doc-1',
      ownerId: 'user-1',
      title: 'Meeting Notes',
      content: 'Agenda item 1',
      updatedAt: '2026-11-16T10:00:00.000Z',
    };

    await cacheDocument(doc);
    const loaded = await getCachedDocument('doc-1');
    expect(loaded).toMatchObject({
      id: 'doc-1',
      title: 'Meeting Notes',
      content: 'Agenda item 1',
    });
    expect(loaded.cachedAt).toBeDefined();
  });

  it('caches document lists sorted by updatedAt descending per owner', async () => {
    await cacheDocuments([
      { id: 'd1', ownerId: 'u1', title: 'Older', updatedAt: '2026-11-15T10:00:00.000Z' },
      { id: 'd2', ownerId: 'u1', title: 'Newer', updatedAt: '2026-11-16T10:00:00.000Z' },
      { id: 'd3', ownerId: 'u2', title: 'Other User', updatedAt: '2026-11-16T12:00:00.000Z' },
    ]);

    const u1Docs = await getCachedDocuments('u1');
    expect(u1Docs.map((d) => d.title)).toEqual(['Newer', 'Older']);

    await removeCachedDocument('d1');
    expect(await getCachedDocument('d1')).toBeNull();

    await clearAllCachedDocuments();
    expect(await getCachedDocuments()).toEqual([]);
  });

  it('stores and retrieves application preferences', async () => {
    expect(await getPreference('missing', 'default')).toBe('default');
    await setPreference('app_preferences', { theme: 'dark', editor: { fontSize: 16 } });
    expect(await getPreference('app_preferences')).toEqual({
      theme: 'dark',
      editor: { fontSize: 16 },
    });
  });
});
