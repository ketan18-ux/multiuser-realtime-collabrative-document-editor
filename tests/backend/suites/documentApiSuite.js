import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import { randomUUID } from 'node:crypto';
import {
  DOCUMENT_TITLE_MAX_LENGTH,
  DOCUMENT_CONTENT_MAX_LENGTH,
} from '@collab-editor/shared/constants';
import { RgaEngine } from '../../../server/src/engines/e3/rga/rgaEngine.js';
import { registerAndLogin } from '../helpers.js';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export function describeDocumentApi(label, createContext) {
  describe(`Document API (${label})`, () => {
    let ctx;
    let alice;
    let bob;

    beforeAll(async () => {
      ctx = await createContext();
      alice = await registerAndLogin(ctx.app, { name: 'Alice Owner' });
      bob = await registerAndLogin(ctx.app, { name: 'Bob Other' });
    });
    afterAll(async () => {
      await ctx?.db.close();
    });

    it('requires authentication on every document endpoint', async () => {
      const id = randomUUID();
      const calls = [
        request(ctx.app).get('/api/documents'),
        request(ctx.app).post('/api/documents').send({}),
        request(ctx.app).get(`/api/documents/${id}`),
        request(ctx.app).put(`/api/documents/${id}`).send({ title: 'x', content: '' }),
        request(ctx.app).patch(`/api/documents/${id}`).send({ title: 'x' }),
        request(ctx.app).delete(`/api/documents/${id}`),
      ];
      for (const response of await Promise.all(calls)) {
        expect(response.status).toBe(401);
      }
    });

    it('creates documents with a default title', async () => {
      const response = await alice.agent.post('/api/documents').send({});
      expect(response.status).toBe(201);
      expect(response.headers.location).toBe(`/api/documents/${response.body.document.id}`);
      expect(response.body.document).toMatchObject({
        title: 'Untitled document',
        content: '',
        ownerId: alice.user.id,
        permission: 'owner',
      });
    });

    it('creates, reads and reopens a document with content', async () => {
      const created = await alice.agent
        .post('/api/documents')
        .send({ title: '  Project plan  ', content: '# Plan\n\nShip phase one.' });
      expect(created.status).toBe(201);
      expect(created.body.document.title).toBe('Project plan');

      const reopened = await alice.agent.get(`/api/documents/${created.body.document.id}`);
      expect(reopened.status).toBe(200);
      expect(reopened.body.document).toMatchObject({
        id: created.body.document.id,
        title: 'Project plan',
        content: '# Plan\n\nShip phase one.',
        ownerName: 'Alice Owner',
      });
    });

    it('lists only the caller\u2019s documents, most recently modified first, with previews', async () => {
      const first = await alice.agent
        .post('/api/documents')
        .send({ title: 'Older', content: 'old text' });
      await sleep(5);
      const second = await alice.agent
        .post('/api/documents')
        .send({ title: 'Newer', content: 'new text' });
      await bob.agent.post('/api/documents').send({ title: 'Bob private' });

      const response = await alice.agent.get('/api/documents');
      expect(response.status).toBe(200);
      const ids = response.body.documents.map((d) => d.id);
      expect(ids.indexOf(second.body.document.id)).toBeLessThan(
        ids.indexOf(first.body.document.id),
      );
      expect(response.body.documents.every((d) => d.ownerId === alice.user.id)).toBe(true);
      expect(response.body.documents.find((d) => d.title === 'Bob private')).toBeUndefined();

      const listed = response.body.documents.find((d) => d.id === first.body.document.id);
      expect(listed).toMatchObject({ preview: 'old text', contentLength: 8, permission: 'owner' });
      expect(listed.content).toBeUndefined();
    });

    it('searches titles and content case-insensitively and treats wildcards literally', async () => {
      await alice.agent
        .post('/api/documents')
        .send({ title: 'Quarterly Budget', content: 'numbers' });
      await alice.agent
        .post('/api/documents')
        .send({ title: 'Notes', content: 'Mention of BUDGET here' });
      await alice.agent.post('/api/documents').send({ title: '100% done', content: '' });

      const budget = await alice.agent.get('/api/documents').query({ search: 'budget' });
      expect(budget.body.documents.map((d) => d.title).sort()).toEqual([
        'Notes',
        'Quarterly Budget',
      ]);

      const percent = await alice.agent.get('/api/documents').query({ search: '%' });
      expect(percent.body.documents.map((d) => d.title)).toEqual(['100% done']);

      const invalid = await alice.agent.get('/api/documents').query({ limit: 0 });
      expect(invalid.status).toBe(400);
    });

    it('PUT replaces title and content and bumps updatedAt', async () => {
      const created = (await alice.agent.post('/api/documents').send({ title: 'Draft' })).body
        .document;
      await sleep(5);
      const response = await alice.agent
        .put(`/api/documents/${created.id}`)
        .send({ title: 'Final', content: 'Final content' });
      expect(response.status).toBe(200);
      expect(response.body.document).toMatchObject({ title: 'Final', content: 'Final content' });
      expect(new Date(response.body.document.updatedAt) > new Date(created.updatedAt)).toBe(true);
      expect(response.body.document.createdAt).toBe(created.createdAt);

      const missingField = await alice.agent
        .put(`/api/documents/${created.id}`)
        .send({ title: 'Only title' });
      expect(missingField.status).toBe(400);
      expect(missingField.body.error.fields).toHaveProperty('content');
    });

    it('PATCH renames or saves content independently', async () => {
      const created = (
        await alice.agent.post('/api/documents').send({ title: 'Rename me', content: 'keep' })
      ).body.document;

      const renamed = await alice.agent
        .patch(`/api/documents/${created.id}`)
        .send({ title: 'Renamed' });
      expect(renamed.status).toBe(200);
      expect(renamed.body.document).toMatchObject({ title: 'Renamed', content: 'keep' });

      const saved = await alice.agent
        .patch(`/api/documents/${created.id}`)
        .send({ content: 'changed' });
      expect(saved.body.document).toMatchObject({ title: 'Renamed', content: 'changed' });

      const empty = await alice.agent.patch(`/api/documents/${created.id}`).send({});
      expect(empty.status).toBe(400);
    });

    it('validates titles and content', async () => {
      const created = (await alice.agent.post('/api/documents').send({})).body.document;
      const cases = [
        { title: '   ' },
        { title: 'x'.repeat(DOCUMENT_TITLE_MAX_LENGTH + 1) },
        { title: 42 },
        { content: { nested: true } },
      ];
      for (const body of cases) {
        const response = await alice.agent.patch(`/api/documents/${created.id}`).send(body);
        expect(response.status).toBe(400);
        expect(response.body.error.code).toBe('VALIDATION_ERROR');
      }
      const tooLong = await alice.agent
        .patch(`/api/documents/${created.id}`)
        .send({ content: 'a'.repeat(DOCUMENT_CONTENT_MAX_LENGTH + 1) });
      expect([400, 413]).toContain(tooLong.status);
    });

    it('deletes documents', async () => {
      const created = (await alice.agent.post('/api/documents').send({ title: 'Temporary' })).body
        .document;
      const response = await alice.agent.delete(`/api/documents/${created.id}`);
      expect(response.status).toBe(204);
      expect((await alice.agent.get(`/api/documents/${created.id}`)).status).toBe(404);
      expect((await alice.agent.delete(`/api/documents/${created.id}`)).status).toBe(404);
    });

    it('returns 404 for unknown or malformed ids', async () => {
      expect((await alice.agent.get(`/api/documents/${randomUUID()}`)).status).toBe(404);
      expect((await alice.agent.get('/api/documents/not-a-uuid')).status).toBe(404);
    });

    it('prevents users from reading, changing or deleting other users\u2019 documents', async () => {
      const secret = (
        await alice.agent.post('/api/documents').send({ title: 'Secret', content: 'classified' })
      ).body.document;
      const url = `/api/documents/${secret.id}`;

      const responses = [
        await bob.agent.get(url),
        await bob.agent.put(url).send({ title: 'Hacked', content: '' }),
        await bob.agent.patch(url).send({ content: 'hacked' }),
        await bob.agent.delete(url),
      ];
      for (const response of responses) {
        expect(response.status).toBe(404);
        expect(JSON.stringify(response.body)).not.toContain('classified');
      }

      const stillThere = await alice.agent.get(url);
      expect(stillThere.body.document).toMatchObject({ title: 'Secret', content: 'classified' });
    });

    it('honours document_members permission_level (edit / view)', async () => {
      const carol = await registerAndLogin(ctx.app, { name: 'Carol Editor' });
      const dave = await registerAndLogin(ctx.app, { name: 'Dave Viewer' });
      const shared = (
        await alice.agent.post('/api/documents').send({ title: 'Shared doc', content: 'v1' })
      ).body.document;
      await ctx.db.members.add({
        id: randomUUID(),
        documentId: shared.id,
        userId: carol.user.id,
        permissionLevel: 'edit',
      });
      await ctx.db.members.add({
        id: randomUUID(),
        documentId: shared.id,
        userId: dave.user.id,
        permissionLevel: 'view',
      });
      const url = `/api/documents/${shared.id}`;

      const carolList = await carol.agent.get('/api/documents');
      expect(carolList.body.documents).toEqual([
        expect.objectContaining({ id: shared.id, permission: 'edit', ownerName: 'Alice Owner' }),
      ]);
      expect((await carol.agent.patch(url).send({ content: 'v2' })).status).toBe(200);
      expect((await carol.agent.delete(url)).status).toBe(403);

      const daveView = await dave.agent.get(url);
      expect(daveView.body.document).toMatchObject({ content: 'v2', permission: 'view' });
      expect((await dave.agent.patch(url).send({ content: 'v3' })).status).toBe(403);
      expect((await dave.agent.delete(url)).status).toBe(403);

      expect((await alice.agent.delete(url)).status).toBe(204);
    });

    it('merges concurrent words from different tabs via RGA ops on PUT instead of removing the first entered word', async () => {
      const doc = (
        await alice.agent.post('/api/documents').send({ title: 'Multi-Tab Merge', content: '' })
      ).body.document;
      const url = `/api/documents/${doc.id}`;

      const tab1Rga = new RgaEngine({ docId: doc.id, siteId: 'siteTab1' });
      const tab2Rga = new RgaEngine({ docId: doc.id, siteId: 'siteTab2' });

      tab1Rga.localInsert(0, 'FirstWord ');
      const save1 = await alice.agent.put(url).send({
        title: 'Multi-Tab Merge',
        content: tab1Rga.getText(),
        ops: tab1Rga.getOperations(),
      });
      expect(save1.status).toBe(200);
      expect(save1.body.document.content).toBe('FirstWord ');

      tab2Rga.localInsert(0, 'SecondWord');
      const save2 = await alice.agent.put(url).send({
        title: 'Multi-Tab Merge',
        content: tab2Rga.getText(),
        ops: tab2Rga.getOperations(),
      });
      expect(save2.status).toBe(200);

      expect(save2.body.document.content).toContain('FirstWord ');
      expect(save2.body.document.content).toContain('SecondWord');
    });

    it('exposes document sync_metrics and summary KPIs via GET /api/documents/:id/metrics', async () => {
      const doc = (
        await alice.agent.post('/api/documents').send({ title: 'KPI Doc', content: 'Hello' })
      ).body.document;
      await ctx.db.metrics.record({
        id: randomUUID(),
        docId: doc.id,
        userId: alice.user.id,
        server: 'local',
        mode: 'delta',
        payloadBytes: 120,
        fullBytes: 2400,
        success: true,
        converged: true,
        recoveryOutcome: null,
      });

      const metricsRes = await alice.agent.get(`/api/documents/${doc.id}/metrics`);
      expect(metricsRes.status).toBe(200);
      expect(metricsRes.body.metrics).toHaveLength(1);
      expect(metricsRes.body.summary).toMatchObject({
        totalEvents: 1,
        successRate: 1,
        convergenceRate: 1,
        meanPayloadRatio: 0.05,
      });

      expect((await bob.agent.get(`/api/documents/${doc.id}/metrics`)).status).toBe(404);
    });

    it('manages collaborators (invite, update permission, remove) via members endpoints', async () => {
      const doc = (
        await alice.agent.post('/api/documents').send({ title: 'Shared Doc', content: 'Team' })
      ).body.document;

      const added = await alice.agent
        .post(`/api/documents/${doc.id}/members`)
        .send({ email: bob.user.email, permissionLevel: 'edit' });
      expect(added.status).toBe(201);
      const bobAfterAdd = added.body.members.find((m) => m.userId === bob.user.id);
      expect(bobAfterAdd).toMatchObject({
        userId: bob.user.id,
        permissionLevel: 'edit',
      });

      const bobAttempt = await bob.agent
        .patch(`/api/documents/${doc.id}/members/${bob.user.id}`)
        .send({ permissionLevel: 'view' });
      expect(bobAttempt.status).toBe(403);

      const updated = await alice.agent
        .patch(`/api/documents/${doc.id}/members/${bob.user.id}`)
        .send({ permissionLevel: 'view' });
      expect(updated.status).toBe(200);
      const bobAfterUpdate = updated.body.members.find((m) => m.userId === bob.user.id);
      expect(bobAfterUpdate.permissionLevel).toBe('view');

      const bobWrite = await bob.agent
        .patch(`/api/documents/${doc.id}`)
        .send({ content: 'Blocked' });
      expect(bobWrite.status).toBe(403);

      const removed = await alice.agent.delete(`/api/documents/${doc.id}/members/${bob.user.id}`);
      expect(removed.status).toBe(200);
      expect(removed.body.members.find((m) => m.userId === bob.user.id)).toBeUndefined();

      expect((await bob.agent.get(`/api/documents/${doc.id}`)).status).toBe(404);
    });

    it('creates, lists, and restores document snapshots', async () => {
      const doc = (
        await alice.agent
          .post('/api/documents')
          .send({ title: 'Snapshot Doc', content: 'Version 1' })
      ).body.document;

      const snap1Res = await alice.agent
        .post(`/api/documents/${doc.id}/snapshots`)
        .send({ label: 'Initial draft' });
      expect(snap1Res.status).toBe(201);
      expect(snap1Res.body.snapshot).toMatchObject({
        documentId: doc.id,
        title: 'Snapshot Doc',
        content: 'Version 1',
        label: 'Initial draft',
      });

      await alice.agent
        .patch(`/api/documents/${doc.id}`)
        .send({ title: 'Snapshot Doc v2', content: 'Version 2 overwritten' });

      const listRes = await alice.agent.get(`/api/documents/${doc.id}/snapshots`);
      expect(listRes.status).toBe(200);
      expect(listRes.body.snapshots).toHaveLength(1);

      const restored = await alice.agent.post(
        `/api/documents/${doc.id}/snapshots/${snap1Res.body.snapshot.id}/restore`,
      );
      expect(restored.status).toBe(200);
      expect(restored.body.document).toMatchObject({
        title: 'Snapshot Doc',
        content: 'Version 1',
      });
    });
  });
}
