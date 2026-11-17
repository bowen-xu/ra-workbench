// Original core/runtime_events.rs, Workbench c54f796.
import type {JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {encodeJsonValue, decodeJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
export interface ApplicationEventTransport {emit(name: string, payload: JsonValue): void | Promise<void>}
/** Event delivery owns neither the pending operation nor its acknowledgement. */
export class RuntimeEvents {
  constructor(private readonly sender: (name: string, payload: JsonValue) => void | Promise<void>) {}
  static forApp(app: ApplicationEventTransport): RuntimeEvents {return new RuntimeEvents((name, payload) => app.emit(name, payload));}
  async emit(name: string, payload: JsonValue): Promise<void> {
    let value: JsonValue;
    try {value = decodeJsonValue(encodeJsonValue(payload));} catch {throw new Error('runtime_event_encode_failed');}
    await this.sender(name, value);
  }
}
