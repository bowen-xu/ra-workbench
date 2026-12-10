import {encodeJsonValue, type JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
export const json = (value: JsonValue) => Buffer.from(encodeJsonValue(value)).toString('utf8');
