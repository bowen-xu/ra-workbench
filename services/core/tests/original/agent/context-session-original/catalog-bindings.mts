// Original catalog.rs cfg(test) validate_parts: the same scoped validator.
import type {Connection} from '../../../../src/storage/connection.mts';
import {WritingScope, type WritingResourceSource} from '../../../../src/agent/writing-resources.mts';
import {validatePartsWithScope} from '../../../../src/agent/context-session/catalog.mts';
import type {Part, Resource} from '../../../../src/agent/context-session/sources.mts';
export * from '../../../../src/agent/context-session/catalog.mts';

export function validateParts(db: Connection, owner: Resource, id: string,
  parts: readonly Part[], source: WritingResourceSource | null): Promise<void> {
  return validatePartsWithScope(db, owner, id, parts, source === null ? null : WritingScope.Static(source));
}
