import type {JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';

/** Opaque HTTP capture request forwarded from Core's loopback receiver to the
 * plugin package providing `connector.capture`. */
export class CaptureRequest {
  constructor(
    readonly route: string,
    readonly payload: JsonValue,
    readonly sessionId: string | null,
    readonly metadata: JsonValue | null,
    readonly bytes: Buffer,
  ) {}
}
