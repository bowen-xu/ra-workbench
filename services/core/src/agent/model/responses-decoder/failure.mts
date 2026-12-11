import { isJsonObject } from '@research-assistant/agent-core/primitives';
// Original responses_decoder/failure.rs, c54f796. Human-readable provider messages never choose retry/policy classes.
import { ModelError } from '@research-assistant/agent-core/model';
import type { JsonValue } from '@research-assistant/workbench-backend-sdk/json-wire';
import { field } from '../responses-decoder.mts';

export function decode(event: JsonValue, kind: string): ModelError {
  const nested = field(event, 'error');
  const error = kind === 'response.failed' ? field(field(event, 'response'), 'error') : isJsonObject(nested) ? nested : event;
  switch (field(error, 'code')) {
    case 'context_length_exceeded': return new ModelError('ContextWindowExceeded');
    case 'organization_usage_limit_exceeded': return new ModelError('UsageLimitReached');
    case 'server_is_overloaded':
    case 'server_overloaded': return new ModelError('ServerOverloaded');
    case 'server_error': return new ModelError('InternalServerError');
    case 'rate_limit_exceeded': return new ModelError('RateLimited');
    case 'invalid_prompt':
    case 'invalid_request': return new ModelError('InvalidRequest');
    case 'invalid_api_key':
    case 'authentication_error': return new ModelError('Authentication');
    default: return new ModelError('Unavailable');
  }
}
