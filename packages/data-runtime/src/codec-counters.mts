/** Logical JSON bytes from actual codec calls; categories overlap by design. */
export interface CodecSnapshot {
  readonly commandEncodes: bigint;
  readonly commandEncodedBytes: bigint;
  readonly commandRoundTrips: bigint;
  readonly commandRoundTripBytes: bigint;
  readonly recordEncodes: bigint;
  readonly recordEncodedBytes: bigint;
  readonly recordDecodes: bigint;
  readonly recordDecodedBytes: bigint;
  readonly fingerprints: bigint;
  readonly fingerprintBytes: bigint;
}

/** Per-owner observation survives close and owns no engine, payload or command. */
export class CodecCounters {
  private readonly counts = {commandEncodes: 0n, commandEncodedBytes: 0n, commandRoundTrips: 0n,
    commandRoundTripBytes: 0n, recordEncodes: 0n, recordEncodedBytes: 0n, recordDecodes: 0n,
    recordDecodedBytes: 0n, fingerprints: 0n, fingerprintBytes: 0n};

  snapshot(): CodecSnapshot {return {...this.counts};}
  commandEncoded(bytes: number): void {this.counts.commandEncodes++; this.counts.commandEncodedBytes += BigInt(bytes);}
  commandRoundTrip(bytes: number): void {this.counts.commandRoundTrips++; this.counts.commandRoundTripBytes += BigInt(bytes);}
  recordEncoded(bytes: number): void {this.counts.recordEncodes++; this.counts.recordEncodedBytes += BigInt(bytes);}
  recordDecoded(bytes: number): void {this.counts.recordDecodes++; this.counts.recordDecodedBytes += BigInt(bytes);}
  fingerprint(bytes: number): void {this.counts.fingerprints++; this.counts.fingerprintBytes += BigInt(bytes);}
}
