export class CustomError extends Error {
  constructor(message?: string, options?: ErrorOptions);
}

export class FormatMismatch extends CustomError {}
export class ChecksumMismatch extends CustomError {}
export class ValidityError extends CustomError {}
export class FormatAssertionError extends FormatMismatch {}
export class UnsupportedDataError extends CustomError {}
export class UnexpectedEOFError extends CustomError {}

export class DummyException {
  constructor(tag: unknown);
  readonly t: unknown;
  static cif(error: unknown, tag: unknown): void;
  get [Symbol.toStringTag](): string;
}
