import { defineConfig } from 'vitest/config';
import base from './vitest.config';

// Unit checks must never reset or connect to an application database.
export default defineConfig({
  ...base,
  test: { ...base.test, include: ['src/**/*.test.ts'], globalSetup: [] },
});
