import { defineConfig } from 'vitest/config';
export default defineConfig({
  test: {
    fileParallelism: false,
    testTimeout: 20000,
    hookTimeout: 30000,
    env: {
      DATABASE_URL: process.env.TEST_DATABASE_URL ?? 'postgres://postgres:postgres@localhost:5432/huddle_test',
      UPLOAD_DIR: './.test-uploads',
      // Every test file signs up many accounts from 127.0.0.1 (test/ratelimits.test.ts lowers it again).
      REGISTER_LIMIT_PER_IP: '100000',
    },
  },
});
