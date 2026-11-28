/*
 * if someone else is using it note that minification can screw up this.constructor.name; i left it this way intentionally
 */
class CustomError extends Error { // note: do NOT throw this it's for comparison and subclassing
  constructor(message, options) {
    super(message, options);
    this.name = this.constructor.name;
    Error.captureStackTrace?.(this, this.constructor);
  }
}

class FormatMismatch extends CustomError {} // the current code is running under an expectation of the given format, that is shown to be untrue
class ChecksumMismatch extends CustomError {} // checksum does not match
class ValidityError extends CustomError {} // within the subject, information exists which is not logically correct, i.e. a negative index
class FormatAssertionError extends FormatMismatch {} // i.e. a reserved field is shown to not be 0/the constant value
class UnsupportedDataError extends CustomError {} // the data is valid (so no ValidityError) but unsupported by this impl
class UnexpectedEOFError extends CustomError {} // the data ended before the structure being read was complete
class DummyException {
  constructor(t) { this.t = t; }
  static cif(e, t) { // catch if
    if (!(e instanceof DummyException && e.t === t)) throw e;
  }
  get [Symbol.toStringTag]() { return 'DummyException'; }
} // just for bailing out, t is used to specify the origin/type so listeners can swallow if it is the allowed type

export { FormatMismatch, ChecksumMismatch, ValidityError, FormatAssertionError, UnsupportedDataError, DummyException, UnexpectedEOFError, CustomError };