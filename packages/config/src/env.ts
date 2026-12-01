import { z } from 'zod';

export const APP_NAMES = [
  'agent-worker',
  'mcp-scheduling',
  'api',
  'jobs',
  'web',
  'simulator',
  'migrations',
  'bootstrap',
  'seed',
] as const;
export type AppName = (typeof APP_NAMES)[number];

export const PROVIDERS = [
  'llm',
  'stt',
  'tts',
  'livekit',
  'calendar',
  'messaging',
  'storage',
  'observability',
] as const;
export type Provider = (typeof PROVIDERS)[number];
export type ProviderMode = 'fake' | 'real';

/** Used only when every provider an app needs is fake and NODE_ENV is not production. */
const LOCAL_SERVICE_TOKEN_SECRET = 'local-development-only-service-token-secret';

const mode = z.enum(['fake', 'real']);
const text = z.string().trim().min(1);
const urlWith = (protocol: RegExp) => z.url({ protocol });
const postgresUrl = urlWith(/^postgres(ql)?$/);
const httpUrl = urlWith(/^https?$/);

const variables = {
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  PROVIDERS_MODE: mode.default('fake'),
  LLM_MODE: mode.optional(),
  STT_MODE: mode.optional(),
  TTS_MODE: mode.optional(),
  LIVEKIT_MODE: mode.optional(),
  CALENDAR_MODE: mode.optional(),
  MESSAGING_MODE: mode.optional(),
  STORAGE_MODE: mode.optional(),
  OBSERVABILITY_MODE: mode.optional(),

  DATABASE_URL: postgresUrl.optional(),
  MIGRATION_DATABASE_URL: postgresUrl.optional(),
  ADMIN_DATABASE_URL: postgresUrl.optional(),
  ANTHROPIC_API_KEY: text.optional(),
  CLAUDE_FAST_MODEL: text.optional(),
  CLAUDE_SMART_MODEL: text.optional(),
  LIVEKIT_URL: urlWith(/^wss?$/).optional(),
  LIVEKIT_API_KEY: text.optional(),
  LIVEKIT_API_SECRET: text.optional(),
  DEEPGRAM_API_KEY: text.optional(),
  SARVAM_API_KEY: text.optional(),
  CARTESIA_API_KEY: text.optional(),
  MCP_SCHEDULING_URL: httpUrl.optional(),
  MCP_PORT: z.coerce.number().int().min(0).max(65535).default(3002),
  SERVICE_TOKEN_SECRET: z.string().min(32).optional(),
  GOOGLE_CLIENT_ID: text.optional(),
  GOOGLE_CLIENT_SECRET: text.optional(),
  GOOGLE_REDIRECT_URI: httpUrl.optional(),
  WHATSAPP_TOKEN: text.optional(),
  WHATSAPP_PHONE_NUMBER_ID: text.optional(),
  WHATSAPP_WEBHOOK_SECRET: text.optional(),
  LANGFUSE_PUBLIC_KEY: text.optional(),
  LANGFUSE_SECRET_KEY: text.optional(),
  LANGFUSE_HOST: httpUrl.optional(),
  S3_RECORDINGS_BUCKET: text.optional(),
  AWS_REGION: text.default('ap-south-1'),
  WEB_BASE_URL: httpUrl.default('http://localhost:3000'),
  API_BASE_URL: httpUrl.default('http://localhost:3001'),
};

const rawSchema = z.object(variables);
export type RawEnv = z.infer<typeof rawSchema>;
type Key = keyof RawEnv;

/** Providers each app talks to directly. Unlisted providers never require credentials. */
const APP_PROVIDERS: Record<AppName, readonly Provider[]> = {
  'agent-worker': ['llm', 'stt', 'tts', 'livekit', 'storage', 'observability'],
  'mcp-scheduling': ['calendar', 'messaging', 'observability'],
  api: ['calendar', 'messaging', 'storage', 'observability'],
  jobs: ['llm', 'calendar', 'messaging', 'storage', 'observability'],
  web: [],
  simulator: ['llm', 'observability'],
  migrations: [],
  bootstrap: [],
  seed: [],
};

const APP_REQUIRED: Record<AppName, readonly Key[]> = {
  'agent-worker': [],
  'mcp-scheduling': ['DATABASE_URL'],
  api: ['DATABASE_URL'],
  jobs: ['DATABASE_URL'],
  web: [],
  simulator: [],
  migrations: ['MIGRATION_DATABASE_URL'],
  bootstrap: ['ADMIN_DATABASE_URL', 'MIGRATION_DATABASE_URL', 'DATABASE_URL'],
  seed: ['DATABASE_URL'],
};

const PROVIDER_REQUIRED: Record<Provider, readonly Key[]> = {
  llm: ['ANTHROPIC_API_KEY', 'CLAUDE_FAST_MODEL', 'CLAUDE_SMART_MODEL'],
  stt: [], // one of two keys, checked below
  tts: ['CARTESIA_API_KEY'],
  livekit: ['LIVEKIT_URL', 'LIVEKIT_API_KEY', 'LIVEKIT_API_SECRET'],
  calendar: ['GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET', 'GOOGLE_REDIRECT_URI'],
  messaging: ['WHATSAPP_TOKEN', 'WHATSAPP_PHONE_NUMBER_ID', 'WHATSAPP_WEBHOOK_SECRET'],
  storage: ['S3_RECORDINGS_BUCKET'],
  observability: ['LANGFUSE_PUBLIC_KEY', 'LANGFUSE_SECRET_KEY', 'LANGFUSE_HOST'],
};

const USES_SERVICE_TOKENS: ReadonlySet<AppName> = new Set([
  'agent-worker',
  'mcp-scheduling',
  'simulator',
]);
const CALLS_MCP: ReadonlySet<AppName> = new Set(['agent-worker', 'simulator']);

export type Env = RawEnv & { readonly providers: Readonly<Record<Provider, ProviderMode>> };

/** Lists variable names and reasons only. Values are never included. */
export class EnvValidationError extends Error {
  override readonly name = 'EnvValidationError';
  constructor(
    readonly app: AppName,
    readonly problems: readonly string[],
  ) {
    super(`Invalid environment for ${app}:\n${problems.map((p) => `  - ${p}`).join('\n')}`);
  }
}

/** Validates the environment for one app and returns only the variables declared here. */
export function loadEnv(
  app: AppName,
  source: Record<string, string | undefined> = process.env,
): Env {
  // A blank value in a .env file means "not set".
  const present = Object.fromEntries(Object.entries(source).filter(([, v]) => v?.trim()));
  const parsed = rawSchema.safeParse(present);
  if (!parsed.success) {
    throw new EnvValidationError(
      app,
      parsed.error.issues.map((i) => `${i.path.join('.')}: ${describe(i)}`),
    );
  }

  const env = parsed.data;
  const problems: string[] = [];
  const providers = Object.fromEntries(
    PROVIDERS.map((p) => [
      p,
      env[`${p.toUpperCase() as Uppercase<Provider>}_MODE`] ?? env.PROVIDERS_MODE,
    ]),
  ) as Record<Provider, ProviderMode>;
  const used = APP_PROVIDERS[app];
  const isProduction = env.NODE_ENV === 'production';
  const allFake = used.every((p) => providers[p] === 'fake');

  const required = new Set<Key>(APP_REQUIRED[app]);
  for (const provider of used) {
    if (providers[provider] === 'real') PROVIDER_REQUIRED[provider].forEach((k) => required.add(k));
    else if (isProduction)
      problems.push(`${provider.toUpperCase()}_MODE: fake providers are not allowed in production`);
  }
  if (
    used.includes('stt') &&
    providers.stt === 'real' &&
    !env.DEEPGRAM_API_KEY &&
    !env.SARVAM_API_KEY
  ) {
    problems.push('DEEPGRAM_API_KEY or SARVAM_API_KEY: one is required');
  }

  if (isProduction || !allFake) {
    if (USES_SERVICE_TOKENS.has(app)) required.add('SERVICE_TOKEN_SECRET');
    if (CALLS_MCP.has(app)) required.add('MCP_SCHEDULING_URL');
  } else {
    if (USES_SERVICE_TOKENS.has(app)) env.SERVICE_TOKEN_SECRET ??= LOCAL_SERVICE_TOKEN_SECRET;
    if (CALLS_MCP.has(app)) env.MCP_SCHEDULING_URL ??= 'http://localhost:3002/mcp';
  }
  if (isProduction) {
    if (env.SERVICE_TOKEN_SECRET === LOCAL_SERVICE_TOKEN_SECRET) {
      problems.push(
        'SERVICE_TOKEN_SECRET: the local development value is not allowed in production',
      );
    }
    if (CALLS_MCP.has(app) && env.MCP_SCHEDULING_URL?.startsWith('http:')) {
      problems.push('MCP_SCHEDULING_URL: https is required in production');
    }
  }
  for (const key of required) if (env[key] === undefined) problems.push(`${key}: required`);
  if (problems.length > 0) throw new EnvValidationError(app, problems);

  return Object.freeze({ ...env, providers: Object.freeze(providers) });
}

/** Zod messages can echo input in some cases, so build our own from safe fields. */
function describe(issue: z.core.$ZodIssue): string {
  if (issue.code === 'invalid_value')
    return `must be one of ${issue.values.map(String).join(', ')}`;
  if (issue.code === 'too_small') return `must have at least ${String(issue.minimum)} characters`;
  return 'has an invalid format';
}
