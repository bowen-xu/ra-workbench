// Original model/transport_error.rs, c54f796. Preserve failure class without URL/body/credential-bearing displays.
import { ModelError } from '@research-assistant/agent-core/model';

function code(error: unknown): string | undefined {
  if (error === null || typeof error !== 'object')
    return undefined;
  if ('code' in error && typeof error.code === 'string')
    return error.code;
  return 'cause' in error ? code(error.cause) : undefined;
}

function timeout(error: unknown): boolean {
  return error !== null && typeof error === 'object' && 'name' in error && error.name === 'TimeoutError' || [
    "ETIMEDOUT",
    "UND_ERR_CONNECT_TIMEOUT",
    "UND_ERR_HEADERS_TIMEOUT",
    "UND_ERR_BODY_TIMEOUT",
  ].includes(code(error) ?? '');
}

export function request(error: unknown): ModelError {
  return new ModelError(timeout(error) ? 'TimedOut' : [
    "ECONNREFUSED",
    "ECONNRESET",
    "ENOTFOUND",
    "EAI_AGAIN",
    "EHOSTUNREACH",
    "ENETUNREACH",
    "UND_ERR_SOCKET",
  ].includes(code(error) ?? '') ? 'ConnectionFailed' : 'Unavailable');
}

export function response(error: unknown): ModelError {
  return new ModelError(timeout(error) ? 'TimedOut' : 'ResponseReadFailed');
}
