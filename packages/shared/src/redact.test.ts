import { describe, expect, it } from 'vitest';
import { redact, redactText } from './redact.js';

describe('redactText', () => {
  it.each([
    '+919800000001',
    '9800000001',
    '98000 00001',
    '+91 98000-00001',
    '(980) 000-0001',
    '९८०००००००१',
    'room call_+919800000001_x7f',
    'tel:+919800000001',
  ])('removes the phone number in %s', (input) => {
    expect(redactText(input)).toContain('[phone]');
    expect(redactText(input)).not.toMatch(/9800|०००/);
  });

  it.each([
    'ananya@example.com',
    'sip:+919800000001@x.sip.livekit.cloud',
    'Key (email)=(ananya@example.com) already exists',
  ])('removes the address in %s', (input) => {
    expect(redactText(input)).not.toMatch(/ananya|9800/);
  });

  it.each([
    'postgresql://app:hunter2@localhost/db',
    'postgresql://app:p@hunter2@localhost/db',
    'Authorization: Bearer hunter2hunter2',
    'https://x.com/f?token=hunter2&a=1',
    '{"api_key":"hunter2"}',
    'sk-ant-api03-hunter2',
    'eyJhbGciOi.hunter2.sig',
  ])('removes the secret in %s', (input) => {
    expect(redactText(input)).not.toContain('hunter2');
  });

  it.each([
    '2026-12-02T18:15:00.000+05:30',
    '2026-12-02 18:15:00',
    '01890000-1234-7123-8123-123456789012',
    'booked 3 slots in 1200 ms',
    'budget 50000 to 100000',
  ])('keeps %s', (input) => {
    expect(redactText(input)).toBe(input);
  });
});

describe('redact', () => {
  it('hides sensitive keys at any depth, in any naming style', () => {
    const out = JSON.stringify(
      redact({
        a: [{ accessToken: 'v1' }],
        'x-api-key': 'v1',
        phone_e164: 'v1',
        contact: { email: 'v1' },
      }),
    );
    expect(out).not.toContain('v1');
  });

  it('keeps token counts and timings', () => {
    const usage = { inputTokens: 120, latencyMs: 840, epoch: 1764576000000, seconds: 1764576000 };
    expect(redact(usage)).toEqual(usage);
  });

  it('catches phone numbers stored as integers', () => {
    expect(redact([9800000001, 919800000001, 9800000001n])).toEqual([
      '[phone]',
      '[phone]',
      '[phone]',
    ]);
  });

  it('drops driver fields from errors but keeps the code and cause', () => {
    const error = Object.assign(new Error('insert failed', { cause: new Error('for a@b.com') }), {
      code: '23P01',
      parameters: ['private'],
      query: 'private',
    });
    const out = JSON.stringify(redact({ err: error }));
    expect(out).toContain('23P01');
    expect(out).not.toMatch(/private|a@b\.com/);
  });

  it('handles cycles, collections, binary and throwing getters', () => {
    const cyclic: Record<string, unknown> = {
      map: new Map([['email', 'a@b.com']]),
      raw: Buffer.from('x'),
    };
    cyclic.self = cyclic;
    const hostile = {
      get boom(): string {
        throw new Error('no');
      },
    };
    expect(redact({ cyclic, hostile })).toEqual({
      cyclic: { map: { email: '[redacted]' }, raw: '[binary]', self: '[circular]' },
      hostile: '[unserializable]',
    });
  });

  it('does not change its input', () => {
    const input = { email: 'a@b.com' };
    redact(input);
    expect(input.email).toBe('a@b.com');
  });
});
