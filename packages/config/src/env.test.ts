import { describe, expect, it } from 'vitest';
import { APP_NAMES, EnvValidationError, loadEnv } from './env.js';

const DB = { DATABASE_URL: 'postgresql://app:hunter2@localhost:5445/creator_voice' };
const SECRET = { SERVICE_TOKEN_SECRET: 'x'.repeat(40) };
const LIVE_LLM = {
  LLM_MODE: 'real',
  ANTHROPIC_API_KEY: 'k',
  CLAUDE_FAST_MODEL: 'claude-haiku-5-5',
  CLAUDE_SMART_MODEL: 'claude-opus-5-5',
};

function problems(...args: Parameters<typeof loadEnv>): string {
  try {
    loadEnv(...args);
  } catch (error) {
    if (error instanceof EnvValidationError) return error.message;
    throw error;
  }
  throw new Error('expected validation to fail');
}

describe('loadEnv', () => {
  it.each(APP_NAMES.filter((a) => a !== 'migrations' && a !== 'bootstrap'))(
    '%s starts in fake mode with only DATABASE_URL',
    (app) => {
      expect(Object.values(loadEnv(app, DB).providers).every((m) => m === 'fake')).toBe(true);
    },
  );

  it('never requires a database for the voice worker or simulator', () => {
    expect(loadEnv('agent-worker', {}).DATABASE_URL).toBeUndefined();
    expect(loadEnv('simulator', {}).DATABASE_URL).toBeUndefined();
  });

  it('requires the owner connection only for migrations', () => {
    expect(problems('migrations', DB)).toContain('MIGRATION_DATABASE_URL: required');
  });

  it('treats blank values as unset', () => {
    expect(problems('api', { DATABASE_URL: '  ' })).toContain('DATABASE_URL: required');
  });

  it('requires credentials only for providers the app uses', () => {
    const message = problems('mcp-scheduling', { ...DB, PROVIDERS_MODE: 'real' });
    expect(message).toContain('GOOGLE_CLIENT_ID');
    expect(message).toContain('SERVICE_TOKEN_SECRET');
    expect(message).not.toContain('ANTHROPIC_API_KEY');
  });

  it('lets one provider override the global mode', () => {
    const env = loadEnv('jobs', { ...DB, ...LIVE_LLM });
    expect(env.providers).toMatchObject({ llm: 'real', calendar: 'fake' });
  });

  it('accepts either speech-to-text key', () => {
    const base = { ...SECRET, STT_MODE: 'real', MCP_SCHEDULING_URL: 'http://localhost:3002/mcp' };
    expect(problems('agent-worker', base)).toContain('DEEPGRAM_API_KEY or SARVAM_API_KEY');
    expect(loadEnv('agent-worker', { ...base, SARVAM_API_KEY: 'k' }).providers.stt).toBe('real');
  });

  it('never falls back to the local secret once a provider is real', () => {
    expect(problems('simulator', LIVE_LLM)).toContain('SERVICE_TOKEN_SECRET: required');
  });

  it('rejects fakes, the local secret and plain http in production', () => {
    const local = loadEnv('agent-worker', {}).SERVICE_TOKEN_SECRET;
    const message = problems('agent-worker', {
      NODE_ENV: 'production',
      SERVICE_TOKEN_SECRET: local,
      MCP_SCHEDULING_URL: 'http://mcp.example.com',
    });
    expect(message).toContain('fake providers are not allowed');
    expect(message).toContain('local development value');
    expect(message).toContain('https is required');
  });

  it('never includes values in errors', () => {
    const message = problems('api', {
      DATABASE_URL: 'mysql://root:hunter2@host/db',
      SERVICE_TOKEN_SECRET: 'tooshort-hunter2',
      NODE_ENV: 'hunter2',
    });
    expect(message).toContain('DATABASE_URL');
    expect(message).not.toContain('hunter2');
  });

  it('drops undeclared variables and freezes the result', () => {
    const env = loadEnv('api', { ...DB, UNRELATED: 'x' });
    expect(env).not.toHaveProperty('UNRELATED');
    expect(Object.isFrozen(env) && Object.isFrozen(env.providers)).toBe(true);
  });
});
