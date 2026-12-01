import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:net';
import type { AddressInfo } from 'node:net';
import { request } from 'node:http';
import { join } from 'node:path';
import { mintServiceToken, newId } from '@cva/shared';
import { afterEach, describe, expect, inject, it } from 'vitest';

// Runs the built server as a real process.
const main = join(import.meta.dirname, '../../dist/main.js');
const SECRET = 'process-test-secret-process-test-secret';
const children: ChildProcess[] = [];
afterEach(() => children.splice(0).forEach((child) => child.kill('SIGKILL')));

async function freePort() {
  const probe = createServer().listen(0, '127.0.0.1');
  await once(probe, 'listening');
  const { port } = probe.address() as AddressInfo;
  probe.close();
  await once(probe, 'close');
  return port;
}

function start(env: Record<string, string>) {
  const child = spawn(process.execPath, [main], { env: { PATH: process.env.PATH, ...env } });
  children.push(child);
  let output = '';
  child.stdout.on('data', (chunk: Buffer) => (output += chunk.toString()));
  child.stderr.on('data', (chunk: Buffer) => (output += chunk.toString()));
  const exit = once(child, 'exit').then(([code]) => code as number | null);
  return { child, exit, output: () => output };
}

describe('the server process', () => {
  it('finishes a running request on SIGTERM, refuses new ones, and exits cleanly', async () => {
    const port = await freePort();
    const base = `http://127.0.0.1:${port}`;
    const env = {
      DATABASE_URL: inject('runtimeUrl'),
      SERVICE_TOKEN_SECRET: SECRET,
      MCP_PORT: String(port),
    };
    const { child, exit, output } = start(env);
    await expect.poll(output, { timeout: 10_000 }).toContain('listening');
    expect((await fetch(`${base}/ready`)).status).toBe(200);

    // An authenticated request whose body is only partly sent is in progress.
    const body = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' });
    const identity = { tenantId: newId(), callId: newId() };
    const req = request(`${base}/mcp`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${await mintServiceToken(identity, { secret: SECRET, audience: 'mcp-scheduling' })}`,
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        'content-length': String(body.length),
      },
    });
    const response = once(req, 'response') as Promise<[{ statusCode: number; resume(): void }]>;
    req.write(body.slice(0, 5));
    await new Promise((resolve) => setTimeout(resolve, 200));

    child.kill('SIGTERM');
    await expect.poll(output).toContain('shutting down');
    await expect(fetch(`${base}/health`)).rejects.toThrow();
    req.end(body.slice(5));
    const [res] = await response;
    res.resume();
    expect(res.statusCode).toBeLessThan(500);
    // Promptly: an idle database pool would otherwise keep the process alive for a while.
    const deadline = new Promise((resolve) => setTimeout(resolve, 3_000, 'still running'));
    expect(await Promise.race([exit, deadline])).toBe(0);
    expect(output()).not.toContain(SECRET);
  });

  it.each([
    ['the database is missing', { SERVICE_TOKEN_SECRET: SECRET }, 'DATABASE_URL'],
    [
      'a secret is too short',
      { DATABASE_URL: 'postgresql://u:p@localhost/x', SERVICE_TOKEN_SECRET: 'hunter2' },
      'SERVICE_TOKEN_SECRET',
    ],
    [
      'production would use fakes',
      {
        NODE_ENV: 'production',
        DATABASE_URL: 'postgresql://u:p@localhost/x',
        SERVICE_TOKEN_SECRET: SECRET,
      },
      'fake providers are not allowed',
    ],
  ])('refuses to start when %s', async (_, env, message) => {
    const { exit, output } = start(env as Record<string, string>);
    expect(await exit).not.toBe(0);
    expect(output()).toContain(message);
    expect(output()).not.toMatch(/hunter2|process-test-secret/);
  });
});
