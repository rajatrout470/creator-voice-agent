const REDACTED = '[redacted]';
const MAX_DEPTH = 8;

// Matched against the key with separators removed, so api_key and x-api-key both hit.
const SECRET_KEY =
  /(token|secret|password|passwd|apikey|authorization|cookie|credentials?|privatekey|databaseurl|connectionstring)$/i;
const PII_KEY =
  /(phone|phonenumber|e164|email|transcript|utterance|speech|callername|contactname|customername|fullname)$/i;

const EMAIL = /[\p{L}\p{Nd}._%+-]+@[\p{L}\p{Nd}-]+(?:\.[\p{L}\p{Nd}-]+)+/gu;
const URL_CREDENTIALS = /(\b[a-z][a-z0-9+.-]*:\/\/)[^\s/@]*:[^\s/]*@/gi;
const SECRET_PARAM =
  /((?:token|secret|password|api[_-]?key|signature)["']?\s*[=:]\s*["']?)[^\s"'&,;]+/gi;
const AUTH_HEADER = /\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi;
const KNOWN_TOKEN = /\b(?:sk-ant-[\w-]+|eyJ[\w-]+\.[\w-]+\.[\w-]*)/g;

// UUIDs and ISO timestamps are matched first so they are kept; what remains is a phone number.
// Underscore counts as a boundary because room names look like "call_+9198..._x".
const KEEP_OR_PHONE =
  /([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}|\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?)|(?<![\p{L}\p{Nd}])\+?\(?\p{Nd}(?:[\s().-]{0,2}\p{Nd}){9,14}(?![\p{L}\p{Nd}])/giu;

export function redactText(input: string): string {
  return input
    .replace(URL_CREDENTIALS, `$1${REDACTED}@`)
    .replace(AUTH_HEADER, `$1 ${REDACTED}`)
    .replace(KNOWN_TOKEN, REDACTED)
    .replace(SECRET_PARAM, `$1${REDACTED}`)
    .replace(EMAIL, '[email]')
    .replace(KEEP_OR_PHONE, (_match, keep: string | undefined) => keep ?? '[phone]');
}

/** Indian mobile numbers stored as integers. These ranges exclude epoch seconds and milliseconds. */
function looksLikePhone(value: number | bigint): boolean {
  return (value >= 6e9 && value < 1e10) || (value >= 916e9 && value < 920e9);
}

export function isSensitiveKey(key: string): boolean {
  const name = key.replace(/[^\p{L}\p{Nd}]/gu, '');
  return SECRET_KEY.test(name) || PII_KEY.test(name);
}

/** Returns a redacted, JSON-safe copy. Never throws and never changes its input. */
export function redact(value: unknown): unknown {
  return visit(value, 0, new Set());
}

function visit(value: unknown, depth: number, ancestors: Set<object>): unknown {
  if (typeof value === 'string') return redactText(value);
  if (typeof value === 'number') return looksLikePhone(value) ? '[phone]' : value;
  if (typeof value === 'bigint') return looksLikePhone(value) ? '[phone]' : value.toString();
  if (value === null || value === undefined || typeof value === 'boolean') return value;
  if (typeof value !== 'object') return `[${typeof value}]`;
  if (ancestors.has(value)) return '[circular]';
  if (depth >= MAX_DEPTH) return '[truncated]';

  ancestors.add(value);
  try {
    const next = (v: unknown) => visit(v, depth + 1, ancestors);
    if (value instanceof Date)
      return Number.isNaN(value.getTime()) ? '[invalid date]' : value.toISOString();
    if (value instanceof Error) return visitError(value, next);
    if (ArrayBuffer.isView(value) || value instanceof ArrayBuffer) return '[binary]';
    if (Array.isArray(value)) return value.map(next);
    if (value instanceof Set) return [...value].map(next);
    if (value instanceof URL) return redactText(value.href);
    const entries: [string, unknown][] =
      value instanceof Map ? [...value].map(([k, v]) => [String(k), v]) : Object.entries(value);
    return Object.fromEntries(
      entries.map(([k, v]) => [redactText(k), isSensitiveKey(k) && v != null ? REDACTED : next(v)]),
    );
  } catch {
    return '[unserializable]';
  } finally {
    ancestors.delete(value);
  }
}

/** Only known-safe fields: database drivers attach queries and parameters to errors. */
function visitError(error: Error, next: (v: unknown) => unknown): Record<string, unknown> {
  const code = (error as { code?: unknown }).code;
  return {
    name: next(error.name),
    message: next(error.message),
    stack: next(error.stack),
    ...(typeof code === 'string' ? { code: next(code) } : {}),
    ...(error.cause === undefined ? {} : { cause: next(error.cause) }),
    ...(error instanceof AggregateError ? { errors: next(error.errors) } : {}),
  };
}
