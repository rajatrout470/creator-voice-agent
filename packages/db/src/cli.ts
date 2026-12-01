import { loadEnv } from '@cva/config';
import { createLogger } from '@cva/shared';
import { bootstrap, setPassword } from './admin.js';
import { migrationDataSource, runtimeDataSource } from './data-source.js';
import { seedDemo } from './seed.js';

const log = createLogger({ service: 'db' });
const passwordIn = (url: string) => decodeURIComponent(new URL(url).password);

async function withMigrations(
  work: (db: ReturnType<typeof migrationDataSource>) => Promise<unknown>,
) {
  const db = await migrationDataSource(loadEnv('migrations').MIGRATION_DATABASE_URL!).initialize();
  try {
    await work(db);
  } finally {
    await db.destroy();
  }
}

const commands: Record<string, () => Promise<void>> = {
  async bootstrap() {
    const env = loadEnv('bootstrap');
    const admin = env.ADMIN_DATABASE_URL!;
    await bootstrap(admin);
    await setPassword(admin, 'app_owner', passwordIn(env.MIGRATION_DATABASE_URL!));
    await setPassword(admin, 'app_runtime', passwordIn(env.DATABASE_URL!));
    log.info('database roles are ready');
  },
  migrate: () =>
    withMigrations(async (db) => {
      const applied = await db.runMigrations();
      log.info('migrations applied', { names: applied.map((m) => m.name) });
    }),
  revert: () =>
    withMigrations(async (db) => {
      await db.undoLastMigration();
      log.info('last migration reverted');
    }),
  async seed() {
    const env = loadEnv('seed');
    if (env.NODE_ENV === 'production') throw new Error('demo data is not allowed in production');
    const db = await runtimeDataSource(env.DATABASE_URL!, 1).initialize();
    try {
      log.info((await seedDemo(db)) ? 'demo tenant created' : 'demo tenant already exists');
    } finally {
      await db.destroy();
    }
  },
};

const command = commands[process.argv[2] ?? ''];
if (!command) {
  log.error('usage: bootstrap | migrate | revert | seed');
  process.exitCode = 1;
} else {
  await command().catch((error: unknown) => {
    log.error('command failed', { error });
    process.exitCode = 1;
  });
}
