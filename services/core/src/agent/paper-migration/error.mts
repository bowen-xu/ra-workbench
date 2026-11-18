// Original paper_migration/error.rs, c54f796: preserve original string and metadata-mutation errors.
import {defineSerde} from '@research-assistant/workbench-backend-sdk/serde';
import type {JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import type {RenameCommandError} from '../catalog-commands.mts';
export class Error extends globalThis.Error {
  constructor(readonly kind: 'InvalidInput' | 'Unavailable' | 'Conflict' | 'Corrupt' | 'Mutation', readonly mutation: RenameCommandError | null = null) {super(kind); this.name = 'PaperMigrationError';}
  toJSON(): JsonValue {return this.kind === 'Mutation' ? this.mutation!.toJSON() : this.kind.slice(0, 1).toLowerCase() + this.kind.slice(1);}
}
export const ErrorSerde = defineSerde<Error>({kind: 'custom', read() {throw new globalThis.Error('paper migration error is serialize-only');}, write(value) {return (value as Error).toJSON();}});
