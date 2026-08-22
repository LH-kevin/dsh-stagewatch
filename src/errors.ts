import { z } from 'zod'

/**
 * StageWatch domain error family. Callers can distinguish:
 *   invalid input      → StageWatchValidationError
 *   conflict           → StageWatchConflictError
 *   not found          → StageWatchNotFoundError
 *   storage failure    → StageWatchStorageError (carries the underlying code)
 *   unsupported data   → StageWatchSchemaVersionError
 */
export class StageWatchError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options)
    this.name = new.target.name
  }
}

export class StageWatchValidationError extends StageWatchError {}

export class StageWatchConflictError extends StageWatchError {}

export class StageWatchNotFoundError extends StageWatchError {}

export class StageWatchStorageError extends StageWatchError {
  /** Stable discriminant from the underlying harness storage error. */
  readonly code: string
  constructor(code: string, message: string, options?: ErrorOptions) {
    super(message, options)
    this.code = code
  }
}

/** A stored medium stamped with a schema version this build cannot read. */
export class StageWatchSchemaVersionError extends StageWatchStorageError {
  constructor(message: string, options?: ErrorOptions) {
    super('version-mismatch', message, options)
  }
}

/** Validate one value against a zod schema, translating failure to StageWatchValidationError. */
export function parseWith<T>(schema: z.ZodType<T>, value: unknown, what: string): T {
  const result = schema.safeParse(value)
  if (!result.success) {
    throw new StageWatchValidationError(`invalid ${what}: ${result.error.message}`, {
      cause: result.error,
    })
  }
  return result.data
}
