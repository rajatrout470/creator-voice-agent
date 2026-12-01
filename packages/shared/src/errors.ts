export type DomainErrorCode =
  | 'invalid_input'
  | 'not_found'
  | 'not_configured'
  | 'offer_expired'
  | 'hold_expired'
  | 'already_confirmed'
  | 'lead_not_eligible'
  | 'provider_unavailable';

/** Expected failures. Edges map `code` to HTTP or MCP errors. Messages must contain no PII. */
export class DomainError extends Error {
  override readonly name = 'DomainError';
  constructor(
    readonly code: DomainErrorCode,
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
  }
}
