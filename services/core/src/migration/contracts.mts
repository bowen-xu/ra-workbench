export interface MigrationFile {
  readonly path: string;
  readonly bytes: string;
  readonly sha256: string;
}

/** Versioned output of the pinned old runtime while it owns the original Raft lock. */
export interface LegacyExportManifest {
  readonly formatVersion: 1;
  readonly migrationId: string;
  readonly runtimeRevision: string;
  readonly epoch: string;
  readonly sourceSchemaVersion: number;
  readonly schemaVersion: number;
  readonly beforeMaterialized: string;
  readonly accepted: string;
  readonly synced: string;
  readonly compacted: string;
  readonly materialized: string;
  readonly integrity: 'ok';
  readonly snapshot: MigrationFile;
  readonly retainedFacts: MigrationFile & {readonly first: string; readonly last: string; readonly count: string};
  readonly backup: {readonly sqlite: MigrationFile; readonly raft: readonly MigrationFile[]; readonly manifest: MigrationFile};
  readonly files: readonly MigrationFile[];
}

export interface SourceRetirement {
  readonly migrationId: string;
  readonly epoch: string;
  readonly accepted: string;
  readonly snapshotSha256: string;
  readonly schemaVersion: 233;
}

/** One concrete exporter session holds the old log lock until close. */
export interface TrustedLegacyExporter {
  prepare(request: {readonly source: string; readonly output: string; readonly migrationId: string}): Promise<LegacyExportManifest>;
  retire(request: SourceRetirement & {readonly generation: string}): Promise<SourceRetirement>;
  close(): Promise<void>;
}

export type MigrationPhase = 'exported' | 'copied' | 'sql-ready' | 'wal-ready' | 'verified' | 'source-retired' | 'published';

export interface MigrationCheckpoint {
  readonly formatVersion: 1;
  readonly migrationId: string;
  readonly manifestSha256: string;
  readonly phase: MigrationPhase;
  readonly generation: string;
  readonly epoch: string;
  readonly accepted: string;
}

export interface DataEnvironmentMarker {
  readonly formatVersion: 1;
  readonly writerGeneration: 1;
  readonly migrationId: string;
  readonly epoch: string;
  readonly generation: string;
  readonly accepted: string;
  readonly manifestSha256: string;
  readonly snapshotSha256: string;
}

export class MigrationError extends Error {
  readonly code: string;
  readonly migrationId: string | undefined;

  constructor(code: string, migrationId?: string, cause?: unknown) {
    super([code, migrationId].filter(Boolean).join(' '), {cause});
    this.name = 'MigrationError';
    this.code = code;
    this.migrationId = migrationId;
  }
}

export function identity(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(value)
    && value !== '00000000-0000-0000-0000-000000000000';
}

export function decimal(value: unknown): value is string {
  return typeof value === 'string' && /^(0|[1-9][0-9]*)$/.test(value) && BigInt(value) <= 0x7fff_ffff_ffff_ffffn;
}

export function sha256(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
}
