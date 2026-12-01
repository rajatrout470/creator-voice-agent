import {
  createServer,
  type IncomingMessage,
  type Server as HttpServer,
  type ServerResponse,
} from 'node:http';
import { context, propagation, ROOT_CONTEXT } from '@opentelemetry/api';
import { toNodeHandler } from '@modelcontextprotocol/node';
import {
  createMcpHandler,
  Server,
  type CallToolResult,
  type ListToolsResult,
} from '@modelcontextprotocol/server';
import type { CallContext } from '@cva/core';
import { TOOLS } from '@cva/scheduling-intake';
import { verifyServiceToken, type Logger } from '@cva/shared';
import { z } from 'zod';
import type { Execute } from './execute.js';

export const AUDIENCE = 'mcp-scheduling';
const MAX_BODY_BYTES = 64 * 1024;

export interface ServerOptions {
  secret: string;
  execute: Execute;
  ping: () => Promise<void>;
  log: Logger;
}

const toolList = Object.entries(TOOLS).map(([name, { description, input, output }]) => ({
  name,
  description,
  inputSchema: z.toJSONSchema(input, { io: 'input' }),
  outputSchema: z.toJSONSchema(output, { io: 'output' }),
})) as ListToolsResult['tools'];

function toResult(result: Awaited<ReturnType<Execute>>): CallToolResult {
  const body = result.ok ? result.output : { error: result.error };
  return {
    content: [{ type: 'text', text: JSON.stringify(body) }],
    structuredContent: body,
    isError: !result.ok,
  };
}

function send(
  res: ServerResponse,
  status: number,
  body: object,
  headers: Record<string, string> = {},
) {
  res.writeHead(status, { 'content-type': 'application/json', connection: 'close', ...headers });
  res.end(JSON.stringify(body));
}

export function createMcpServer({ secret, execute, ping, log }: ServerOptions): HttpServer {
  let draining = false;

  async function authenticate(req: IncomingMessage): Promise<CallContext | null> {
    const token = /^Bearer ([\w.-]{1,4096})$/.exec(req.headers.authorization ?? '')?.[1];
    return token ? verifyServiceToken(token, { secret, audience: AUDIENCE }) : null;
  }

  async function serveMcp(req: IncomingMessage, res: ServerResponse): Promise<void> {
    // Service-to-service only: browsers always send Origin on cross-site requests.
    if (req.headers.origin !== undefined) return send(res, 403, { error: 'forbidden' });
    // Verified before anything in the body is read.
    const ctx = await authenticate(req);
    if (!ctx) return send(res, 401, { error: 'unauthorized' }, { 'www-authenticate': 'Bearer' });
    if (req.method !== 'POST')
      return send(res, 405, { error: 'method not allowed' }, { allow: 'POST' });

    // A fresh handler per request closes over the verified identity, so none can be shared.
    const handler = createMcpHandler(
      () => {
        const server = new Server(
          { name: AUDIENCE, version: '1.0.0' },
          { capabilities: { tools: {} } },
        );
        server.setRequestHandler('tools/list', () => ({ tools: toolList }));
        server.setRequestHandler('tools/call', async ({ params }) =>
          toResult(await execute(ctx, params.name, params.arguments ?? {})),
        );
        return server;
      },
      {
        legacy: 'reject',
        responseMode: 'json',
        maxSubscriptions: 0,
        keepAliveMs: 0,
        maxRequestBodySize: MAX_BODY_BYTES,
        onerror: (error) => log.warn('request rejected', { error }),
      },
    );
    res.on('close', () => void handler.close().catch(() => undefined));
    const parent = propagation.extract(ROOT_CONTEXT, req.headers);
    const serve = toNodeHandler(handler);
    // The adapter's types predate exactOptionalPropertyTypes; a Node request is what it expects.
    await context.with(parent, () => serve(req as Parameters<typeof serve>[0], res));
  }

  const http = createServer((req, res) => {
    const path = (req.url ?? '').split('?')[0];
    const work = async () => {
      if (path === '/mcp') return serveMcp(req, res);
      if (path === '/health') return send(res, 200, { status: 'ok' });
      if (path === '/ready') {
        const ready =
          !draining &&
          (await ping().then(
            () => true,
            () => false,
          ));
        return send(res, ready ? 200 : 503, { status: ready ? 'ready' : 'not ready' });
      }
      return send(res, 404, { error: 'not found' });
    };
    work().catch((error: unknown) => {
      log.error('request failed', { error });
      if (!res.headersSent) send(res, 500, { error: 'internal' });
      else res.destroy();
    });
  });
  http.headersTimeout = 5_000;
  http.requestTimeout = 10_000;
  http.on('draining', () => {
    draining = true;
  });
  return http;
}
