import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';

export default defineConfig({
  test: {
    testTimeout: 15_000,
    hookTimeout: 20_000,
    maxWorkers: 4,
    projects: [
      {
        plugins: [react()],
        test: {
          name: 'frontend',
          environment: 'jsdom',
          include: ['tests/frontend/**/*.test.{js,jsx}'],
          setupFiles: ['tests/frontend/setup.js'],
          css: false,
        },
      },
      {
        test: {
          name: 'backend',
          environment: 'node',
          include: ['tests/backend/**/*.test.js'],
          env: { NODE_ENV: 'test' },
        },
      },
      {
        test: {
          name: 'e3',
          environment: 'node',
          include: ['tests/e3/**/*.test.js'],
          env: { NODE_ENV: 'test' },
        },
      },
      {
        test: {
          name: 'e2',
          environment: 'jsdom',
          include: ['tests/e2/**/*.test.js'],
          setupFiles: ['tests/frontend/setup.js'],
        },
      },
      {
        test: {
          name: 'e1',
          environment: 'jsdom',
          include: ['tests/e1/**/*.test.js'],
          setupFiles: ['tests/frontend/setup.js'],
        },
      },
      {
        test: {
          name: 'e4',
          environment: 'jsdom',
          include: ['tests/e4/**/*.test.js'],
          setupFiles: ['tests/frontend/setup.js'],
        },
      },
      {
        test: {
          name: 'integration',
          environment: 'node',
          include: ['tests/integration/**/*.test.js'],
          env: { NODE_ENV: 'test' },
          testTimeout: 60_000,
          hookTimeout: 120_000,
          // The PostgreSQL suites share one embedded server; run files sequentially.
          fileParallelism: false,
        },
      },
    ],
  },
});
