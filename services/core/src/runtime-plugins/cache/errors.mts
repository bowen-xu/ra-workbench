import type {JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';

/** A cache failure says nothing about the plugin's own data. */
export class PluginCacheError extends Error {
  constructor(readonly code: 'plugin_cache_entry_invalid' | 'plugin_cache_operation_unknown' | 'plugin_cache_retired',
    message: string, readonly details: Readonly<Record<string, JsonValue>> = {}) {
    super(message); this.name = 'PluginCacheError';
  }
  toJSON(): JsonValue {return {code: this.code, message: this.message, ...this.details};}
}
