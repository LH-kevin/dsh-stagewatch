import { DomainError } from '@deepseek-ai/dsh-storage-domain'
import { StorageError } from '@deepseek-ai/dsh-storage'
import { StageWatchSchemaVersionError, StageWatchStorageError } from '../errors.js'
import type { Clock } from '../clock.js'
import type { IdGenerator } from '../model/ids.js'

/**
 * Translate harness storage failures (DomainError / StorageError) into the
 * StageWatch error family at the repository/store boundary. `version-mismatch`
 * becomes StageWatchSchemaVersionError; everything else keeps its stable code.
 */
export function mapStorageError(error: unknown): never {
  if (error instanceof StageWatchStorageError) throw error
  if (error instanceof DomainError) {
    // DomainError codes: already-open / facet-unsupported / invalid-record /
    // missing-key / closed — none is a version concern.
    throw new StageWatchStorageError(error.code, error.message, { cause: error })
  }
  if (error instanceof StorageError) {
    if (error.code === 'version-mismatch') {
      throw new StageWatchSchemaVersionError(error.message, { cause: error })
    }
    throw new StageWatchStorageError(error.code, error.message, { cause: error })
  }
  throw error
}

export interface RepositoryDeps {
  clock: Clock
  idGen: IdGenerator
}
