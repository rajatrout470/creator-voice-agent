import { jwtVerify, SignJWT } from 'jose';
import { isUuid } from './ids.js';

const ISSUER = 'cva';
const ALGORITHM = 'HS256';
const TTL_SECONDS = 60;
const MAX_AGE_SECONDS = 120;
const CLOCK_TOLERANCE_SECONDS = 5;

export interface ServiceIdentity {
  readonly tenantId: string;
  readonly callId: string;
}

const keyOf = (secret: string) => {
  const key = new TextEncoder().encode(secret);
  if (key.length < 32) throw new Error('service token secret must have at least 32 bytes');
  return key;
};

/** Short-lived, and valid for one call and one receiving service. Mint a new one per request. */
export function mintServiceToken(
  identity: ServiceIdentity,
  options: { secret: string; audience: string; now?: Date },
): Promise<string> {
  const issued = Math.floor((options.now ?? new Date()).getTime() / 1000);
  return new SignJWT({ tenantId: identity.tenantId, callId: identity.callId })
    .setProtectedHeader({ alg: ALGORITHM, typ: 'JWT' })
    .setIssuer(ISSUER)
    .setAudience(options.audience)
    .setIssuedAt(issued)
    .setExpirationTime(issued + TTL_SECONDS)
    .sign(keyOf(options.secret));
}

/** Null for anything invalid, with no reason, so callers cannot leak one. */
export async function verifyServiceToken(
  token: string,
  options: { secret: string; audience: string; now?: Date },
): Promise<ServiceIdentity | null> {
  const key = keyOf(options.secret);
  try {
    const { payload } = await jwtVerify(token, key, {
      algorithms: [ALGORITHM],
      issuer: ISSUER,
      audience: options.audience,
      requiredClaims: ['iat', 'exp'],
      // Also limits tokens minted with an overly long expiry.
      maxTokenAge: MAX_AGE_SECONDS,
      clockTolerance: CLOCK_TOLERANCE_SECONDS,
      ...(options.now ? { currentDate: options.now } : {}),
    });
    // One exact audience: a token for several services is not for this one.
    if (payload.aud !== options.audience) return null;
    const { tenantId, callId } = payload;
    return isUuid(tenantId) && isUuid(callId) ? { tenantId, callId } : null;
  } catch {
    return null;
  }
}
