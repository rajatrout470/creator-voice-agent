import { globSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { ESLint } from 'eslint';
import { describe, expect, it } from 'vitest';

const root = join(import.meta.dirname, '..');
const eslint = new ESLint({ cwd: root });

async function violations(filePath: string, code: string): Promise<number> {
  const [result] = await eslint.lintText(code, { filePath: join(root, filePath) });
  return result?.messages.filter((m) => m.ruleId === 'no-restricted-syntax').length ?? 0;
}

interface Manifest {
  name: string;
  [field: string]: unknown;
}
const manifests = globSync('{apps,packages,packs,tools,infra}/*/package.json', { cwd: root }).map(
  (file) => ({
    dir: dirname(file),
    json: JSON.parse(readFileSync(join(root, file), 'utf8')) as Manifest,
  }),
);
const depsOf = (m: Manifest) =>
  ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies'].flatMap((f) =>
    Object.entries((m[f] ?? {}) as Record<string, string>),
  );

describe('import boundaries', () => {
  it.each([
    "import { Entity } from 'typeorm';",
    "import type { DataSource } from 'typeorm';",
    "import x from 'typeorm/driver/x.js';",
    "export { Entity } from 'typeorm';",
    "export * from 'typeorm';",
    "const x = await import('typeorm');",
    "type X = import('typeorm').DataSource;",
    "const x = require('typeorm');",
    "import { TypeOrmModule } from '@nestjs/typeorm';",
  ])('blocks outside packages/db: %s', async (code) => {
    expect(await violations('apps/api/src/x.ts', code)).toBeGreaterThan(0);
    expect(await violations('packages/core/src/x.ts', code)).toBeGreaterThan(0);
    expect(await violations('packages/engine/src/x.ts', code)).toBeGreaterThan(0);
  });

  it('allows TypeORM in packages/db', async () => {
    expect(await violations('packages/db/src/x.ts', "import { Entity } from 'typeorm';")).toBe(0);
  });

  it.each(['packages/engine', 'apps/agent-worker'])(
    'keeps %s away from data and domain code',
    async (dir) => {
      expect(await violations(`${dir}/src/x.ts`, "import '@cva/db';")).toBe(1);
      expect(await violations(`${dir}/src/x.ts`, "import '@cva/core';")).toBe(1);
      expect(await violations(`${dir}/src/x.ts`, "import '@cva/shared';")).toBe(0);
    },
  );

  it('lets apps wire in the database, but not core', async () => {
    expect(await violations('apps/api/src/x.ts', "import '@cva/db';")).toBe(0);
    expect(await violations('packages/core/src/x.ts', "import '@cva/db';")).toBe(1);
  });
});

describe('package manifests', () => {
  it('finds every workspace from the plan', () => {
    expect(manifests).toHaveLength(15);
  });

  it('declares TypeORM only in packages/db', () => {
    const offenders = manifests
      .filter(
        ({ dir, json }) =>
          dir !== 'packages/db' && depsOf(json).some(([n]) => /^(@nestjs\/)?typeorm$/.test(n)),
      )
      .map(({ dir }) => dir);
    expect(offenders).toEqual([]);
  });

  it('gives the engine and voice worker no path to the database, even indirectly', () => {
    const byName = new Map(manifests.map(({ json }) => [json.name, json]));
    const reach = (name: string, seen = new Set<string>()): Set<string> => {
      const manifest = byName.get(name);
      if (!manifest || seen.has(name)) return seen;
      seen.add(name);
      depsOf(manifest).forEach(([dep]) => reach(dep, seen));
      return seen;
    };
    for (const name of ['@cva/engine', '@cva/agent-worker']) {
      expect(reach(name)).toContain(name);
      expect(reach(name)).not.toContain('@cva/db');
    }
  });

  it('pins every external version exactly', () => {
    const rootManifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as Manifest;
    const loose = [...manifests.map((m) => m.json), rootManifest]
      .flatMap(depsOf)
      .filter(([, v]) => !v.startsWith('workspace:') && !/^\d+\.\d+\.\d+$/.test(v));
    expect(loose).toEqual([]);
  });
});
