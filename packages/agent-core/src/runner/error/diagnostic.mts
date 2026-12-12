// Original closed native-owner recovery diagnostic, runner/error/diagnostic.rs at c54f796.
import { encodeCanonicalJsonValue } from '@research-assistant/workbench-backend-sdk/json-wire';
import type { JsonValue } from '@research-assistant/workbench-backend-sdk/json-wire';
import { writeShape } from '@research-assistant/workbench-backend-sdk/serde';
import { FieldsSerde } from './diagnostic.wire.mts';
import { isNilUuid, isJsonObject, utf8Length } from '../../primitives.mts';

const OPAQUE = ['callId', 'targetRequestId', 'callRequestId', 'journalRequestId'] as const;
const DISPLAY_BYTES = 1024n - utf8Length('tool_outcome_unknown: ');

export class InvalidToolOutcomeDiagnostic extends Error {
  constructor() {
    super('invalid tool outcome diagnostic');
    this.name = 'InvalidToolOutcomeDiagnostic';
  }
}

function invalid(): never {
  throw new InvalidToolOutcomeDiagnostic();
}
const token = (value: string): boolean => utf8Length(value) <= 101n && /^[A-Za-z][A-Za-z0-9_-]*$/u.test(value);
const identifier = (value: string): boolean => utf8Length(value) <= 1024n && /^[A-Za-z0-9_.:/-]+$/u.test(value);

function encoded(value: JsonValue): Uint8Array {
  try {
    return encodeCanonicalJsonValue(value);
  } catch {
    return invalid();
  }
}

function displaySummary(value: Readonly<Record<string, JsonValue>>): Record<string, JsonValue> {
  const summary = { ...structuredClone(value) };
  for (const key of OPAQUE)
    delete summary[key];
  summary.identifiersOmitted = true;
  if (BigInt(encoded(summary).length) > DISPLAY_BYTES)
    invalid();
  let omitted = false;
  for (const key of OPAQUE) {
    if (Object.hasOwn(value, key)) {
      const item = value[key];
      if (item !== undefined)
        summary[key] = structuredClone(item);
      if (BigInt(encoded(summary).length) > DISPLAY_BYTES) {
        delete summary[key];
        omitted = true;
      }
    }
  }
  if (!omitted)
    delete summary.identifiersOmitted;
  return summary;
}

export class ToolOutcomeDiagnostic {
  readonly #full: {
    [key: string]: JsonValue;
  };
  readonly #display: {
    [key: string]: JsonValue;
  };
  private constructor(full: {
    [key: string]: JsonValue;
  }, display: {
    [key: string]: JsonValue;
  }) {
    this.#full = full;
    this.#display = display;
  }
  static tryFromValue(value: JsonValue): ToolOutcomeDiagnostic {
    if (!isJsonObject(value))
      invalid();
    if (Object.keys(value).length > 16 || Object.values(value).some(item => typeof item === 'string' ? utf8Length(item) > 1024n
      : item !== null && typeof item !== 'number' && typeof item !== 'bigint') || encoded(value).length > 8192) {
      invalid();
    }
    let fields: ReturnType<typeof FieldsSerde.decode>;
    try {
      fields = FieldsSerde.decode(encoded(value));
    } catch {
      return invalid();
    }
    const uuids = [
      fields.conversationId,
      fields.requestId,
      fields.turnId,
      fields.operationId,
      fields.contextSnapshotId,
      fields.childConversationId,
      fields.childTurnId,
      fields.childContextSnapshotId,
      fields.childArchiveOperationId,
      fields.resourceId,
      fields.leaseId,
      fields.resultId,
    ];
    const archive = [fields.childArchiveIntentVersion, fields.childArchiveOperationId, fields.childArchiveExpectedWatermark];
    const validArchive = archive.every(item => item === null) || fields.childArchiveIntentVersion === 1 && fields.childArchiveOperationId !== null
      && fields.childArchiveExpectedWatermark !== null && fields.childArchiveExpectedWatermark <= 9007199254740991n
      && fields.requestId !== null && fields.resultId !== null;
    if (!token(fields.code) || !token(fields.phase) || !token(fields.safeCause) || uuids.some(id => id !== null && isNilUuid(id)) || !validArchive
      || [
        fields.callId,
        fields.callRequestId,
        fields.targetRequestId,
        fields.journalRequestId,
      ].some(item => item !== null && !identifier(item))
      || fields.sqliteCode !== null && !token(fields.sqliteCode) || fields.sqliteExtendedCode !== null && fields.sqliteExtendedCode < 0) {
      invalid();
    }
    let encodedFields: JsonValue;
    try {
      encodedFields = writeShape(FieldsSerde.shape, fields);
    } catch {
      return invalid();
    }
    if (!isJsonObject(encodedFields))
      invalid();
    const canonical = { ...encodedFields };
    for (const [key, item] of Object.entries(value)) {
      if (item === null)
        canonical[key] = null;
    }
    if (encoded(canonical).length > 8192)
      invalid();
    return new ToolOutcomeDiagnostic(canonical, displaySummary(canonical));
  }
  clone(): ToolOutcomeDiagnostic {
    return new ToolOutcomeDiagnostic(structuredClone(this.#full), structuredClone(this.#display));
  }
  toValue(): JsonValue {
    return structuredClone(this.#full);
  }
  toJSON(): JsonValue {
    return this.toValue();
  }
  toString(): string {
    return new TextDecoder().decode(encoded(this.#display));
  }
}
