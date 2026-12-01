import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['{apps,packages,packs,tools,infra}/*/src/**/*.test.ts', 'tests/**/*.test.ts'],
    restoreMocks: true,
  },
});
