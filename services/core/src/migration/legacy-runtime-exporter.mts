import {spawn} from 'node:child_process';
import type {ChildProcessWithoutNullStreams} from 'node:child_process';
import {mkdir, readFile} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {MigrationError, sha256} from './contracts.mts';
import type {LegacyExportManifest, SourceRetirement, TrustedLegacyExporter} from './contracts.mts';
import {hashFile, readJson} from './files.mts';
import {decodeLegacyManifest} from './manifest.mts';

export interface LegacyRuntimeDescriptor {
  readonly formatVersion: 1;
  readonly runtimeRevision: string;
  readonly executable: string;
  readonly sha256: string;
  readonly patchSha256: string;
  readonly testName: string;
}

/** Explicit offline upgrade adapter. Normal Core startup consumes the published environment. */
export class LegacyRuntimeExporter implements TrustedLegacyExporter {
  private readonly descriptor: LegacyRuntimeDescriptor;
  private child: ChildProcessWithoutNullStreams | undefined;
  private exited: Promise<void> | undefined;
  private output = '';
  private exportRoot = '';
  private migrationId = '';
  private stopped: MigrationError | undefined;
  private readonly signal: AbortSignal | undefined;
  private readonly waiting = new Map<string, {resolve(): void; reject(cause: unknown): void}>();

  constructor(descriptor: LegacyRuntimeDescriptor, options: {readonly signal?: AbortSignal} = {}) {
    this.descriptor = descriptor; this.signal = options.signal;
  }

  async prepare(request: {source: string; output: string; migrationId: string}): Promise<LegacyExportManifest> {
    if (this.child) throw new MigrationError('data_legacy_exporter_in_use', request.migrationId);
    const descriptor = this.descriptor;
    if (descriptor.formatVersion !== 1 || descriptor.runtimeRevision !== 'c54f79601cc6bd5fb778b939535a4ef95dd32d70'
      || !path.isAbsolute(descriptor.executable) || !sha256(descriptor.sha256) || !sha256(descriptor.patchSha256)
      || descriptor.testName !== 'storage::rollback_search_tests::upgrade::migration_export::legacy_tool'
      || await hashFile(descriptor.executable) !== descriptor.sha256) throw new MigrationError('data_legacy_tool_identity_mismatch', request.migrationId);
    await mkdir(request.output, {recursive: true, mode: 0o700});
    this.exportRoot = request.output;
    this.migrationId = request.migrationId;
    const child = spawn(descriptor.executable, ['--exact', descriptor.testName, '--ignored', '--nocapture', '--test-threads=1'], {
      signal: this.signal, stdio: ['pipe', 'pipe', 'pipe'], env: {...process.env, RA_LEGACY_MODE: 'export',
        RA_LEGACY_SOURCE: request.source, RA_LEGACY_OUTPUT: request.output, RA_LEGACY_MIGRATION_ID: request.migrationId,
        RA_LEGACY_MIGRATION_SQL: fileURLToPath(new URL('./0233_typescript_data_environment.sql', import.meta.url))},
    });
    this.child = child;
    child.stdout.setEncoding('utf8').on('data', value => {
      this.output = (this.output + String(value)).slice(-16384);
      for (const [token, waiter] of this.waiting) if (this.output.includes(token)) {
        this.output = this.output.replace(token, ''); this.waiting.delete(token); waiter.resolve();
      }
    });
    // Compiler/test diagnostics stay local. No command bodies cross this protocol.
    child.stderr.resume();
    this.exited = new Promise<void>((resolve, reject) => {
      child.once('error', cause => {
        this.stopped = new MigrationError('data_legacy_exporter_failed', request.migrationId, cause);
        this.failWaiters(this.stopped); reject(this.stopped);
      });
      child.once('exit', (code, signal) => {
        const cause = new MigrationError(code === 0 ? 'data_legacy_exporter_closed' : 'data_legacy_exporter_failed', request.migrationId, {exitCode: code, signal});
        this.stopped = cause;
        this.failWaiters(cause);
        if (code === 0 && signal === null) resolve(); else reject(cause);
      });
    });
    // Exit can happen before the protocol caller starts awaiting the close receipt.
    void this.exited.catch(() => undefined);
    await this.waitFor('LEGACY_EXPORT_READY');
    const manifest = decodeLegacyManifest(await readJson(path.join(request.output, 'manifest.json')));
    if (manifest.migrationId !== request.migrationId) throw new MigrationError('data_legacy_tool_identity_mismatch', request.migrationId);
    return manifest;
  }

  async retire(request: SourceRetirement & {generation: string}): Promise<SourceRetirement> {
    if (!this.child || request.migrationId !== this.migrationId) throw new MigrationError('data_legacy_exporter_closed', request.migrationId);
    const completed = this.waitFor('LEGACY_SOURCE_RETIRED');
    this.child.stdin.write(JSON.stringify({type: 'verify-retirement', migrationId: request.migrationId}) + '\n');
    await completed;
    const value = await readJson(path.join(this.exportRoot, 'retirement.json'));
    if (typeof value !== 'object' || value === null || !('migrationId' in value) || value.migrationId !== request.migrationId
      || !('epoch' in value) || value.epoch !== request.epoch || !('accepted' in value) || value.accepted !== request.accepted
      || !('snapshotSha256' in value) || value.snapshotSha256 !== request.snapshotSha256
      || !('schemaVersion' in value) || value.schemaVersion !== 233) throw new MigrationError('data_legacy_retirement_mismatch', request.migrationId);
    return value as SourceRetirement;
  }

  async close(): Promise<void> {
    const child = this.child;
    if (!child) return;
    this.child = undefined;
    child.stdin.end();
    await this.exited;
  }

  private waitFor(token: string): Promise<void> {
    if (this.output.includes(token)) {
      this.output = this.output.replace(token, '');
      return Promise.resolve();
    }
    if (this.stopped) return Promise.reject(this.stopped);
    // Offline drain duration depends on retained data. The caller owns cancellation.
    return new Promise<void>((resolve, reject) => {this.waiting.set(token, {resolve, reject});});
  }

  private failWaiters(cause: unknown): void {
    for (const waiter of this.waiting.values()) waiter.reject(cause);
    this.waiting.clear();
  }
}

export async function readLegacyRuntimeDescriptor(filename: string): Promise<LegacyRuntimeDescriptor> {
  const value: unknown = JSON.parse(await readFile(filename, 'utf8'));
  if (typeof value !== 'object' || value === null || !('formatVersion' in value) || value.formatVersion !== 1
    || !('runtimeRevision' in value) || typeof value.runtimeRevision !== 'string'
    || !('executable' in value) || typeof value.executable !== 'string' || !('sha256' in value) || !sha256(value.sha256)
    || !('patchSha256' in value) || !sha256(value.patchSha256) || !('testName' in value) || typeof value.testName !== 'string') {
    throw new MigrationError('data_legacy_tool_descriptor_invalid');
  }
  return value as LegacyRuntimeDescriptor;
}
