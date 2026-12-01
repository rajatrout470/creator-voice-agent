import { defineConfig } from 'vitest/config';

const workspaces = '{apps,packages,packs,tools,infra}/*/src/**';

export default defineConfig({
  test: {
    restoreMocks: true,
    projects: [
      {
        extends: true,
        test: {
          name: 'unit',
          include: [`${workspaces}/*.test.ts`, 'tests/**/*.test.ts'],
          exclude: ['**/integration/**', '**/node_modules/**'],
        },
      },
      {
        extends: true,
        test: {
          name: 'integration',
          include: [`${workspaces}/integration/**/*.test.ts`],
          globalSetup: './packages/db/src/integration/global-setup.ts',
          testTimeout: 20_000,
          hookTimeout: 60_000,
        },
      },
    ],
  },
});
