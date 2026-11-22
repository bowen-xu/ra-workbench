/** Physical Node owner for the pinned query candidate; selection/version cutover stays with App. */
import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {homedir} from 'node:os';
import {join, resolve} from 'node:path';
import {createDuckDB, NODE_RUNTIME, VoidLogger} from '@duckdb/duckdb-wasm/blocking';
import {createNoteCollation, createNoteTextProjection, noteCollationExtensionSha256} from '@research-assistant/note-query';
import type {NoteCollation, NoteTextProjection} from '@research-assistant/note-query';
import type {ProjectionRuntime} from './text-projection.mts';

const require = createRequire(import.meta.url);
const extensionUrl = 'https://extensions.duckdb.org/v1.4.3/wasm_eh/icu.duckdb_extension.wasm';
const extensionCache = join(homedir(), '.duckdb/extensions/extensions.duckdb.org/v1.4.3/wasm_eh/icu.duckdb_extension.wasm');
type Engine = Awaited<ReturnType<typeof createDuckDB>>;
type Connection = ReturnType<Engine['connect']>;
interface Resources {
  readonly engine: Engine;
  readonly connection: Connection;
  readonly collation: NoteCollation;
  readonly text: NoteTextProjection;
}

export class NoteProjectionRuntimeError extends Error {
  constructor(readonly code: 'note_query_extension_unavailable' | 'note_query_extension_integrity' | 'note_query_runtime_closed', options?: ErrorOptions) {
    super(code, options); this.name = 'NoteProjectionRuntimeError';
  }
}

/** Close only after all SQL callbacks using this borrowed runtime have stopped. */
export class NodeNoteProjectionRuntime implements ProjectionRuntime, Disposable {
  private resources: Resources | undefined;
  readonly text: NoteTextProjection;
  readonly collation: NoteCollation;
  constructor(resources: Resources) {
    this.resources = resources;
    this.text = {
      normalizationVersion: resources.text.normalizationVersion,
      fold: value => this.active().text.fold(value),
      queryTerms: value => this.active().text.queryTerms(value),
      displayTitle: (body, quote, fallback) => this.active().text.displayTitle(body, quote, fallback),
    };
    this.collation = {
      collationVersion: resources.collation.collationVersion,
      sortKey: value => this.active().collation.sortKey(value),
      close: () => this.close(),
    };
  }
  private active(): Resources {
    if (this.resources === undefined) throw new NoteProjectionRuntimeError('note_query_runtime_closed');
    return this.resources;
  }
  close(): void {
    const resources = this.resources;
    if (resources === undefined) return;
    this.resources = undefined;
    const errors: unknown[] = [];
    for (const release of [() => resources.collation.close(), () => resources.connection.close(), () => resources.engine.reset()]) {
      try {release();} catch (error) {errors.push(error);}
    }
    if (errors.length > 0) throw new AggregateError(errors, 'note_query_runtime_close_failed');
  }
  [Symbol.dispose](): void {this.close();}
}

export interface NodeNoteProjectionOptions {
  /** Optional staged/package resource, verified in addition to the official loader cache. */
  readonly extensionFile?: string;
  readonly signal?: AbortSignal;
}

async function verifyExtension(file: string, signal?: AbortSignal): Promise<void> {
  let bytes: Uint8Array;
  try {bytes = await readFile(file, signal === undefined ? {} : {signal});}
  catch (cause) {
    signal?.throwIfAborted();
    throw new NoteProjectionRuntimeError('note_query_extension_unavailable', {cause});
  }
  if (createHash('sha256').update(bytes).digest('hex') !== noteCollationExtensionSha256) {
    throw new NoteProjectionRuntimeError('note_query_extension_integrity');
  }
}

/**
 * Uses existing local official artifacts only. The official blocking loader uses
 * its fixed cache; verify it before LOAD so missing resources cannot trigger a download.
 * This creates the pinned versioned producer. Persisted-key cutover is performed
 * only by migration 234, after its atomic rebuild has completed.
 */
export async function openNoteProjectionRuntime(options: NodeNoteProjectionOptions = {}): Promise<NodeNoteProjectionRuntime> {
  options.signal?.throwIfAborted();
  if (options.extensionFile !== undefined && resolve(options.extensionFile) !== resolve(extensionCache)) {
    await verifyExtension(options.extensionFile, options.signal);
  }
  await verifyExtension(extensionCache, options.signal);
  options.signal?.throwIfAborted();
  const engine = await createDuckDB({
    mvp: {mainModule: require.resolve('@duckdb/duckdb-wasm/dist/duckdb-mvp.wasm'), mainWorker: require.resolve('@duckdb/duckdb-wasm/dist/duckdb-node-mvp.worker.cjs')},
    eh: {mainModule: require.resolve('@duckdb/duckdb-wasm/dist/duckdb-eh.wasm'), mainWorker: require.resolve('@duckdb/duckdb-wasm/dist/duckdb-node-eh.worker.cjs')},
  }, new VoidLogger(), NODE_RUNTIME);
  let initialized = false, connection: Connection | undefined, collation: NoteCollation | undefined;
  try {
    await engine.instantiate(() => {}); initialized = true;
    options.signal?.throwIfAborted();
    connection = engine.connect();
    connection.query(`LOAD '${extensionUrl}'`);
    collation = createNoteCollation(connection);
    return new NodeNoteProjectionRuntime({engine, connection, collation, text: createNoteTextProjection()});
  } catch (cause) {
    const errors: unknown[] = [cause];
    for (const release of [() => collation?.close(), () => connection?.close(), () => {if (initialized) engine.reset();}]) {
      try {release();} catch (error) {errors.push(error);}
    }
    if (errors.length > 1) throw new AggregateError(errors, 'note_query_runtime_initialization_failed');
    throw cause;
  }
}
