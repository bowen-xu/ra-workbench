// Original resource_tools/file_handle.rs: stable attachment IDs resolve only in current authorized entries.
import { rustTrim } from '@research-assistant/agent-core/primitives';
import { RunError } from '@research-assistant/agent-core/runner';
import { Error } from '../error.mts';
import { isAttachmentResource } from '../sources.mts';
import type { Entry } from '../resource-tools.mts';

export function schema() {
  return {
    type: 'string',
    minLength: 1,
    maxLength: 1024,
    description: "Unified file ID from the source prompt/directory. Reads the file's current structured content; no local path or separate parse ID is needed. If multiple page scopes exist, use their listed sourceId instead.",
  };
}

export function validate(source: string | null, file: string | null, required: boolean): void {
  if (source !== null && file !== null || required && source === null && file === null) {
    throw new RunError('ToolArguments', 'Provide exactly one of fileId or sourceId for reading; search may omit both to search the authorized directory.');
  }
  if ([source, file].some(id => id !== null && (rustTrim(id) === '' || Buffer.byteLength(id) > 1024 || id.includes('\0')))) {
    throw new RunError('ToolArguments', 'fileId/sourceId must be a non-empty authorized ID, at most 1024 UTF-8 bytes, without NUL.');
  }
}

export function id(entry: Entry): string | null {
  return entry.resource !== null && isAttachmentResource(entry.resource) ? entry.resource.attachmentId : null;
}

export function find(entries: readonly Entry[], source: string | null, file: string | null): Entry {
  const matches = entries.filter(entry => source !== null && entry.identity.sourceId === source || file !== null && id(entry) === file);
  if (matches.length === 0)
    throw new Error('SourceUnavailable');
  if (matches.length !== 1)
    throw new Error('InvalidInput');
  return matches[0]!;
}
