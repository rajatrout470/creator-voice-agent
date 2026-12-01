import { pino, type DestinationStream, type Level, type Logger as Pino } from 'pino';
import { trace } from '@opentelemetry/api';
import { redact, redactText } from './redact.js';

type Fields = Record<string, unknown>;

/** Deliberately small: pino is not exposed, so nothing can be logged without redaction. */
export interface Logger {
  fatal(message: string, fields?: Fields): void;
  error(message: string, fields?: Fields): void;
  warn(message: string, fields?: Fields): void;
  info(message: string, fields?: Fields): void;
  debug(message: string, fields?: Fields): void;
  trace(message: string, fields?: Fields): void;
  child(fields: Fields): Logger;
}

export interface LoggerOptions {
  service: string;
  level?: Level | 'silent';
  destination?: DestinationStream;
}

export function createLogger({ service, level = 'info', destination }: LoggerOptions): Logger {
  const options = {
    level,
    base: { service },
    timestamp: () => `,"time":"${new Date().toISOString()}"`,
    // Errors are already redacted plain objects, so pino must not reserialize them.
    serializers: { err: (value: unknown) => value, error: (value: unknown) => value },
    formatters: { level: (label: string) => ({ level: label }) },
  };
  return wrap(destination ? pino(options, destination) : pino(options), {});
}

// Fields from callers cannot replace these.
const RESERVED = ['level', 'time', 'service', 'msg', 'traceId', 'spanId'];

function wrap(base: Pino, bound: Fields): Logger {
  const write =
    (level: Level) =>
    (message: string, fields: Fields = {}): void => {
      if (!base.isLevelEnabled(level)) return;
      const safe = redact({ ...bound, ...fields }) as Fields;
      for (const key of RESERVED) delete safe[key];
      const span = trace.getActiveSpan()?.spanContext();
      const ids = span ? { traceId: span.traceId, spanId: span.spanId } : {};
      base[level]({ ...safe, ...ids }, '%s', redactText(message));
    };
  return {
    fatal: write('fatal'),
    error: write('error'),
    warn: write('warn'),
    info: write('info'),
    debug: write('debug'),
    trace: write('trace'),
    child: (fields) => wrap(base, { ...bound, ...fields }),
  };
}
