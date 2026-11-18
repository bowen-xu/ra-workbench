/** Narrow an already decoded serde_json::Value map; this is not a codec. */
import type{JsonValue}from'@research-assistant/workbench-backend-sdk/json-wire';
export function isJsonObject(value:unknown):value is Record<string,JsonValue>{return value!==null&&typeof value==='object'&&!Array.isArray(value);}
