import { SignJWT, UnsecuredJWT } from 'jose';
import { describe, expect, it } from 'vitest';
import { newId } from './ids.js';
import { mintServiceToken, verifyServiceToken } from './service-token.js';

const secret = 's'.repeat(32);
const audience = 'mcp-scheduling';
const now = new Date('2026-12-01T00:00:00Z');
const at = (seconds: number) => new Date(now.getTime() + seconds * 1000);
const identity = { tenantId: newId(), callId: newId() };
const verify = (token: string, o = {}) =>
  verifyServiceToken(token, { secret, audience, now, ...o });

/** A correctly signed token with chosen claims. */
const forge = (claims: object, key = secret, alg = 'HS256') =>
  new SignJWT({
    iss: 'cva',
    aud: audience,
    iat: now.getTime() / 1000,
    exp: now.getTime() / 1000 + 60,
    ...identity,
    ...claims,
  })
    .setProtectedHeader({ alg })
    .sign(new TextEncoder().encode(key));

describe('service tokens', () => {
  it('round-trips the identity and nothing else', async () => {
    expect(await verify(await mintServiceToken(identity, { secret, audience, now }))).toEqual(
      identity,
    );
    expect(await verify(await forge({ role: 'admin' }))).toEqual(identity);
  });

  it('expires after a minute, with a small clock tolerance', async () => {
    const token = await mintServiceToken(identity, { secret, audience, now });
    expect(await verify(token, { now: at(64) })).toEqual(identity);
    expect(await verify(token, { now: at(66) })).toBeNull();
    expect(await verify(token, { now: at(-10) })).toBeNull();
  });

  it.each([
    ['another issuer', { iss: 'other' }],
    ['another audience', { aud: 'api' }],
    ['several audiences', { aud: [audience, 'api'] }],
    ['no expiry', { exp: undefined }],
    ['no issue time', { iat: undefined }],
    [
      'a far expiry on an old token',
      { iat: at(-300).getTime() / 1000, exp: at(3600).getTime() / 1000 },
    ],
    ['no tenant', { tenantId: undefined }],
    ['no call', { callId: undefined }],
    ['a malformed tenant', { tenantId: "' OR true" }],
    ['a non-string call', { callId: { $ne: null } }],
  ])('rejects %s', async (_, claims) => {
    expect(await verify(await forge(claims))).toBeNull();
  });

  it('rejects other keys, algorithms, unsigned and altered tokens', async () => {
    expect(await verify(await forge({}, 'x'.repeat(32)))).toBeNull();
    expect(await verify(await forge({}, secret.repeat(2), 'HS512'))).toBeNull();
    expect(
      await verifyServiceToken(await forge({}, secret.repeat(2), 'HS512'), {
        secret: secret.repeat(2),
        audience,
        now,
      }),
    ).toBeNull();
    expect(
      await verify(
        new UnsecuredJWT({ ...identity })
          .setIssuer('cva')
          .setAudience(audience)
          .setExpirationTime(at(60))
          .encode(),
      ),
    ).toBeNull();
    const [head, , signature] = (await forge({})).split('.');
    const body = Buffer.from(JSON.stringify({ ...identity, tenantId: newId() })).toString(
      'base64url',
    );
    expect(await verify(`${head}.${body}.${signature}`)).toBeNull();
    for (const bad of ['', 'x', 'a.b.c']) expect(await verify(bad)).toBeNull();
  });

  it('refuses weak secrets', () => {
    expect(() => mintServiceToken(identity, { secret: 'short', audience })).toThrow('32 bytes');
  });
});
