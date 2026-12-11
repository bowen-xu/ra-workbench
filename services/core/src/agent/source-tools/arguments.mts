// Original source argument errors contain the contract only, never submitted IDs/text.
import { RunError } from '@research-assistant/agent-core/runner';
import type { ToolCall } from '@research-assistant/agent-core/model';
import { encodeJsonValue } from '@research-assistant/workbench-backend-sdk/json-wire';
import { LIST, READ, SEARCH, ListArgsSerde, ReadArgsSerde } from '../source-tools.mts';
import { validateArguments as validateSearch } from './search.mts';

export function validateArguments(call: ToolCall) {
  const invalid = (message: string) => new RunError('ToolArguments', message);
  if ([LIST, READ, SEARCH].includes(call.name) && (call.arguments === null || typeof call.arguments !== 'object' || Array.isArray(call.arguments))) {
    throw invalid('Source tools require an object matching their declared parameters.');
  }
  if (call.name === LIST) {
    try {
      ListArgsSerde.decode(encodeJsonValue(call.arguments));
    } catch {
      throw invalid('offset must be a non-negative integer; omit it for the first page. No extra fields are accepted.');
    }
  } else if (call.name === READ) {
    let args;
    try {
      args = ReadArgsSerde.decode(encodeJsonValue(call.arguments));
    } catch {
      throw invalid('Provide sourceId (string), startChar (non-negative integer, default 0), and maxChars (integer 1–8000, default 2000). No extra fields are accepted.');
    }
    if (!/[^\p{White_Space}]/u.test(args.sourceId)) {
      throw invalid('sourceId must be a non-empty string from research_list_sources.');
    }
    if (args.maxChars === 0n || args.maxChars > 8000n) {
      throw invalid('maxChars must be between 1 and 8000 Unicode characters. Read at most 8000, then use the returned nextChar as startChar to read the next page.');
    }
  } else if (call.name === SEARCH) {
    validateSearch(call.arguments);
  } else {
    throw new RunError('ToolRejected');
  }
}
