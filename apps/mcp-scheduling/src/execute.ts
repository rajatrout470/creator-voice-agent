import type { AuditService, CallContext, ContactService } from '@cva/core';
import { isToolName, TOOLS, type ToolError, type ToolName } from '@cva/scheduling-intake';
import { DomainError, withSpan, type Logger } from '@cva/shared';
import type { Handlers } from './handlers.js';

type ErrorCode = ToolError['error']['code'];
export type ToolResult =
  { ok: true; output: Record<string, unknown> } | { ok: false; error: ToolError['error'] };

export interface ExecutorOptions {
  handlers: Handlers;
  contacts: ContactService;
  audit: AuditService;
  log: Logger;
  timeoutMs?: number;
}

const RETRYABLE: ReadonlySet<ErrorCode> = new Set(['provider_unavailable', 'timeout', 'internal']);
const MAX_AUDIT_NAME = 64;

const failure = (code: ErrorCode, message: string): ToolResult => ({
  ok: false,
  error: { code, message, retryable: RETRYABLE.has(code) },
});

class TimeoutError extends Error {}

async function withTimeout<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const expiry = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new TimeoutError()), ms);
  });
  try {
    return await Promise.race([work, expiry]);
  } finally {
    clearTimeout(timer);
  }
}

/** Runs one tool call. Never throws, because the MCP SDK sends thrown messages to the client. */
export function createExecutor(options: ExecutorOptions) {
  const { handlers, contacts, audit, log, timeoutMs = 5_000 } = options;

  async function run(ctx: CallContext, name: ToolName, args: unknown): Promise<ToolResult> {
    const { input, output } = TOOLS[name];
    const parsed = input.safeParse(args);
    if (!parsed.success) {
      // Field names only. Values, and unrecognized names, come from the caller.
      const fields = [...new Set(parsed.error.issues.map((i) => i.path.join('.') || 'arguments'))];
      return failure('invalid_input', `invalid fields: ${fields.join(', ')}`);
    }
    const handler = handlers[name] as (ctx: CallContext, input: unknown) => Promise<unknown>;
    // A timed-out handler may still finish. Every tool is safe to repeat.
    const result = await withTimeout(handler(ctx, parsed.data), timeoutMs);
    return { ok: true, output: output.parse(result) };
  }

  function toFailure(error: unknown, name: string): ToolResult {
    if (error instanceof DomainError) {
      if (error.code === 'provider_unavailable')
        log.warn('provider unavailable', { tool: name, error });
      return failure(error.code, error.message);
    }
    if (error instanceof TimeoutError) return failure('timeout', 'the request took too long');
    log.error('tool failed', { tool: name, error });
    return failure('internal', 'something went wrong');
  }

  return async function execute(
    ctx: CallContext,
    name: string,
    args: unknown,
  ): Promise<ToolResult> {
    const known = isToolName(name);
    const label = known ? name : 'unknown';
    return withSpan(
      `tool:${label}`,
      { tenantId: ctx.tenantId, callId: ctx.callId },
      async (span) => {
        let result: ToolResult;
        try {
          if (!(await withTimeout(contacts.callExists(ctx), timeoutMs))) {
            log.warn('token names a call that does not exist', { tool: label });
            return failure('not_found', 'call not found');
          }
          result = known ? await run(ctx, name, args) : failure('unknown_tool', 'no such tool');
        } catch (error) {
          result = toFailure(error, label);
        }
        const outcome = result.ok ? 'ok' : result.error.code;
        span.setAttribute('outcome', outcome);
        try {
          await withTimeout(
            audit.record(ctx.tenantId, {
              callId: ctx.callId,
              actor: 'agent',
              action: known ? `tool:${name}` : `tool:unknown:${name.slice(0, MAX_AUDIT_NAME)}`,
              input: args,
              result: outcome,
            }),
            timeoutMs,
          );
        } catch (error) {
          // The work is already done, so reporting a failure here would mislead the caller.
          log.error('audit event was not written', { tool: label, outcome, error });
        }
        return result;
      },
    );
  };
}
export type Execute = ReturnType<typeof createExecutor>;
