import { InMemorySpanExporter } from '@opentelemetry/sdk-trace-base';
import { trace } from '@opentelemetry/api';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { createLogger } from './logger.js';
import { startTracing, withSpan } from './tracing.js';

const exporter = new InMemorySpanExporter();
const tracing = startTracing({ service: 'test', exporter });
afterAll(() => tracing.shutdown());
beforeEach(async () => {
  // Spans are batched, so drain the previous test's before clearing.
  await tracing.flush();
  exporter.reset();
});

function capture(level: 'info' | 'silent' = 'info') {
  const lines: string[] = [];
  const logger = createLogger({
    service: 'test',
    level,
    destination: { write: (l) => void lines.push(l) },
  });
  return { logger, lines, last: () => JSON.parse(lines.at(-1) ?? '{}') as Record<string, unknown> };
}

describe('logger', () => {
  it('redacts messages, fields and child fields', () => {
    const { logger, lines } = capture();
    logger
      .child({ caller: '+919800000001' })
      .info('from a@b.com', { err: new Error('call 9800000001') });
    expect(lines.join()).not.toMatch(/98000|a@b\.com/);
    expect(lines.join()).toContain('[phone]');
  });

  it('does not let callers replace core fields', () => {
    const { logger, last } = capture();
    logger.info('real', { msg: 'fake', level: 'fatal', service: 'other' });
    expect(last()).toMatchObject({ msg: 'real', level: 'info', service: 'test' });
  });

  it('logs percent signs literally', () => {
    const { logger, last } = capture();
    logger.info('100%s sure %d');
    expect(last().msg).toBe('100%s sure %d');
  });

  it('respects the level', () => {
    const { logger, lines } = capture('silent');
    logger.fatal('x');
    expect(lines).toEqual([]);
  });

  it('attaches the active trace id', async () => {
    const { logger, last } = capture();
    await withSpan('turn', {}, (span) => {
      logger.info('inside');
      expect(last().traceId).toBe(span.spanContext().traceId);
    });
  });
});

describe('tracing', () => {
  it('nests spans within one trace', async () => {
    await withSpan('turn', {}, () => withSpan('tool', {}, () => undefined));
    await tracing.flush();
    const [tool, turn] = exporter.getFinishedSpans();
    expect(tool?.spanContext().traceId).toBe(turn?.spanContext().traceId);
    expect(tool?.parentSpanContext?.spanId).toBe(turn?.spanContext().spanId);
    expect(tool?.resource.attributes['service.name']).toBe('test');
    expect(tool?.duration).toHaveLength(2);
  });

  it('records failures, rethrows, and redacts everything exported', async () => {
    const failing = withSpan(
      'call +919800000001',
      { 'caller.phone': 'p1', note: 'a@b.com' },
      () => {
        throw new Error('no answer from 9800000001');
      },
    );
    await expect(failing).rejects.toThrow('no answer');
    await tracing.flush();
    const [span] = exporter.getFinishedSpans();
    expect(span?.status.code).toBe(2);
    const exported = JSON.stringify([span?.name, span?.attributes, span?.events, span?.status]);
    expect(exported).toContain('exception');
    expect(exported).not.toMatch(/9800|a@b\.com|p1/);
  });

  it('redacts spans created without our helper', async () => {
    trace
      .getTracer('third-party')
      .startSpan('x', { attributes: { url: 'sip:+919800000001@h.com' } })
      .end();
    await tracing.flush();
    expect(JSON.stringify(exporter.getFinishedSpans()[0]?.attributes)).not.toContain('9800');
  });
});
