import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import { registerAndLogin } from '../helpers.js';

export function describeUserApi(label, createContext) {
  describe(`User profile API (${label})`, () => {
    let ctx;
    beforeAll(async () => {
      ctx = await createContext();
    });
    afterAll(async () => {
      await ctx?.db.close();
    });

    it('requires authentication', async () => {
      expect((await request(ctx.app).get('/api/users/me')).status).toBe(401);
      expect((await request(ctx.app).put('/api/users/me').send({ name: 'X Y' })).status).toBe(401);
    });

    it('returns the profile without sensitive fields', async () => {
      const { agent, email } = await registerAndLogin(ctx.app, { name: 'Grace Hopper' });
      const response = await agent.get('/api/users/me');
      expect(response.status).toBe(200);
      expect(response.body.user).toMatchObject({ name: 'Grace Hopper', email });
      expect(Object.keys(response.body.user).sort()).toEqual([
        'createdAt',
        'email',
        'id',
        'name',
        'updatedAt',
      ]);
    });

    it('updates the display name', async () => {
      const { agent } = await registerAndLogin(ctx.app, { name: 'Old Name' });
      const response = await agent
        .put('/api/users/me')
        .send({ name: '  New   Name ', email: 'ignored@example.com' });
      expect(response.status).toBe(200);
      expect(response.body.user.name).toBe('New Name');
      expect(response.body.user.email).not.toBe('ignored@example.com');
      expect((await agent.get('/api/auth/me')).body.user.name).toBe('New Name');
    });

    it('validates the display name', async () => {
      const { agent } = await registerAndLogin(ctx.app);
      for (const name of ['', ' ', 'A', 'x'.repeat(81), 123]) {
        const response = await agent.put('/api/users/me').send({ name });
        expect(response.status).toBe(400);
        expect(response.body.error.fields).toHaveProperty('name');
      }
    });
  });
}
