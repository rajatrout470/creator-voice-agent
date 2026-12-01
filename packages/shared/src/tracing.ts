import { SpanStatusCode, trace, type Attributes, type Span } from '@opentelemetry/api';
import { resourceFromAttributes } from '@opentelemetry/resources';
import {
  BatchSpanProcessor,
  type ReadableSpan,
  type SpanExporter,
} from '@opentelemetry/sdk-trace-base';
import { NodeTracerProvider } from '@opentelemetry/sdk-trace-node';
import { isSensitiveKey, redact, redactText } from './redact.js';

export interface Tracing {
  flush(): Promise<void>;
  shutdown(): Promise<void>;
}

/** Registers global tracing. Everything exported, including third-party spans, is redacted. */
export function startTracing(options: { service: string; exporter?: SpanExporter }): Tracing {
  const provider = new NodeTracerProvider({
    resource: resourceFromAttributes({ 'service.name': options.service }),
    spanProcessors: options.exporter
      ? [new BatchSpanProcessor(redactingExporter(options.exporter))]
      : [],
  });
  provider.register();
  return {
    flush: () => provider.forceFlush(),
    shutdown: () => provider.shutdown(),
  };
}

/** Runs work inside a span, recording duration and failure. */
export async function withSpan<T>(
  name: string,
  attributes: Attributes,
  work: (span: Span) => Promise<T> | T,
): Promise<T> {
  return trace.getTracer('creator-voice').startActiveSpan(name, { attributes }, async (span) => {
    try {
      return await work(span);
    } catch (error) {
      span.recordException(error instanceof Error ? error : String(error));
      span.setStatus({ code: SpanStatusCode.ERROR });
      throw error;
    } finally {
      span.end();
    }
  });
}

export function redactingExporter(inner: SpanExporter): SpanExporter {
  return {
    export: (spans, done) => inner.export(spans.map(redactSpan), done),
    shutdown: () => inner.shutdown(),
    forceFlush: async () => inner.forceFlush?.(),
  };
}

function redactSpan(span: ReadableSpan): ReadableSpan {
  // Delegate to the original for ids and timing; override only what can carry data.
  return Object.create(span, {
    name: { value: redactText(span.name), enumerable: true },
    attributes: { value: redactAttributes(span.attributes), enumerable: true },
    events: {
      value: span.events.map((event) => ({
        ...event,
        name: redactText(event.name),
        ...(event.attributes ? { attributes: redactAttributes(event.attributes) } : {}),
      })),
      enumerable: true,
    },
    links: {
      value: span.links.map((link) => ({
        ...link,
        ...(link.attributes ? { attributes: redactAttributes(link.attributes) } : {}),
      })),
      enumerable: true,
    },
    status: {
      value: {
        ...span.status,
        ...(span.status.message ? { message: redactText(span.status.message) } : {}),
      },
      enumerable: true,
    },
  }) as ReadableSpan;
}

/** Sensitivity is decided by how the dotted key ends, as in "caller.phone". */
function redactAttributes(attributes: Attributes): Attributes {
  return Object.fromEntries(
    Object.entries(attributes).map(([key, value]) => [
      key,
      isSensitiveKey(key) ? '[redacted]' : (redact(value) as Attributes[string]),
    ]),
  );
}
