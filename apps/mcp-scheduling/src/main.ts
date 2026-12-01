import { once } from 'node:events';
import { loadEnv } from '@cva/config';
import { openDatabase } from '@cva/db';
import { FakeCalendar, FakeMessaging } from '@cva/integrations';
import { createLogger, startTracing, systemClock } from '@cva/shared';
import { createApp } from './app.js';

const DRAIN_MS = 15_000;

const env = loadEnv('mcp-scheduling');
const log = createLogger({ service: 'mcp-scheduling', level: env.LOG_LEVEL });
const tracing = startTracing({ service: 'mcp-scheduling' });

for (const provider of ['calendar', 'messaging', 'observability'] as const) {
  if (env.providers[provider] === 'real') {
    throw new Error(`the real ${provider} provider is not available yet`);
  }
}

const database = await openDatabase(env.DATABASE_URL!);
const { server } = createApp({
  database,
  calendar: new FakeCalendar(),
  messaging: new FakeMessaging(),
  clock: systemClock,
  log,
  secret: env.SERVICE_TOKEN_SECRET!,
});
server.listen(env.MCP_PORT);
await once(server, 'listening');
log.info('listening', { port: env.MCP_PORT });

/** Stops accepting work, lets running requests finish, then closes. */
async function shutdown(signal: string) {
  log.info('shutting down', { signal });
  const force = setTimeout(() => server.closeAllConnections(), DRAIN_MS);
  server.close();
  // A connection whose request ends during the drain would otherwise linger in keep-alive.
  const sweep = setInterval(() => server.closeIdleConnections(), 50);
  await once(server, 'close');
  clearInterval(sweep);
  clearTimeout(force);
  await database.close();
  await tracing.shutdown();
}
for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.once(signal, () => {
    shutdown(signal).catch((error: unknown) => {
      log.fatal('shutdown failed', { error });
      process.exitCode = 1;
    });
  });
}
