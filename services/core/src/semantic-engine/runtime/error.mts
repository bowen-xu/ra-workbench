import type { EngineErrorResponse } from '@research-assistant/semantic-engine-api';
export type EngineErrorKind = 'InvalidInput' | 'IncompatibleRequest' | 'IncompatibleSchema' | 'Arrow' | 'LanceDb' | 'Json' | 'Runtime';
export class EngineError extends Error {
  constructor(readonly kind: EngineErrorKind, detail = '', options?: ErrorOptions) {
    const message = kind === 'InvalidInput' ? `invalid semantic engine input: ${detail}`
      : kind === 'IncompatibleRequest' ? 'semantic engine request is incompatible'
        : kind === 'IncompatibleSchema' ? 'semantic engine Arrow schema is incompatible'
          : kind === 'Arrow' ? 'semantic engine Arrow data is invalid'
            : kind === 'LanceDb' ? 'LanceDB operation failed' : kind === 'Json' ? 'semantic engine JSON payload is invalid' : 'semantic engine runtime could not start';
    super(message, options); this.name = 'EngineError';
  }
  response(): EngineErrorResponse {
    const codes: Record<EngineErrorKind, string> = { InvalidInput: 'invalid_input', IncompatibleRequest: 'incompatible_request',
      IncompatibleSchema: 'incompatible_schema', Arrow: 'incompatible_schema', LanceDb: 'lancedb_error', Json: 'invalid_json', Runtime: 'runtime_error' };
    return { code: codes[this.kind], message: this.message };
  }
}
