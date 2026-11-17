export type LogErrorKind = 'CapacityNotAccepted' | 'InvalidArgument' | 'EpochMismatch' | 'Corrupt'
  | 'Compacted' | 'Poisoned' | 'EnginePanic' | 'Engine' | 'Io' | 'RecordTooLarge' | 'Encoding';
const codes: Record<LogErrorKind, string> = {CapacityNotAccepted: 'log_capacity_not_accepted', InvalidArgument: 'log_invalid_argument',
  EpochMismatch: 'log_epoch_mismatch', Corrupt: 'log_corrupt', Compacted: 'log_compacted', Poisoned: 'log_poisoned',
  EnginePanic: 'log_engine_panic', Engine: 'log_engine_error', Io: 'log_io_error', RecordTooLarge: 'log_record_too_large', Encoding: 'log_encoding_error'};
/** Original native-log classifications preserve known rejection versus unknown write. */
export class LogError extends Error {
  readonly code: string;
  constructor(readonly kind: LogErrorKind, readonly details: {readonly operation?: string; readonly reason?: string;
    readonly used?: bigint; readonly reserved?: bigint; readonly requested?: bigint; readonly limit?: bigint; readonly cause?: unknown} = {}) {
    const fields = [codes[kind], details.operation, details.reason];
    if (kind === 'CapacityNotAccepted') fields.push('used=' + details.used, 'reserved=' + details.reserved, 'requested=' + details.requested, 'limit=' + details.limit);
    super(fields.filter(value => value !== undefined).join(' '), {cause: details.cause}); this.name = 'LogError'; this.code = codes[kind];
  }
}
