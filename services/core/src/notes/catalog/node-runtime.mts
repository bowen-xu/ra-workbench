/** Physical Node owner for note text projection and system ICU sort keys. */
import {createNoteTextProjection} from '@research-assistant/note-query';
import type {NoteCollation, NoteTextProjection} from '@research-assistant/note-query';
import type {ProjectionRuntime} from './text-projection.mts';
import {openSystemIcuCollation} from './system-icu-collation.mts';

interface Resources {
  readonly collation: NoteCollation;
  readonly text: NoteTextProjection;
}

export class NoteProjectionRuntimeError extends Error {
  constructor(readonly code: 'note_query_extension_unavailable' | 'note_query_extension_integrity' | 'note_query_runtime_closed', options?: ErrorOptions) {
    super(code, options); this.name = 'NoteProjectionRuntimeError';
  }
}

function releaseResources(resources: Resources): void {
  resources.collation.close();
}

/** Close only after all SQL callbacks using this borrowed runtime have stopped. */
export class NodeNoteProjectionRuntime implements ProjectionRuntime, Disposable {
  private resources: Resources | undefined;
  private closed = false;
  readonly text: NoteTextProjection;
  readonly collation: NoteCollation;
  readonly ensureReady: () => Promise<void>;
  constructor(resources: Resources) {
    this.resources = resources;
    const collationVersion = resources.collation.collationVersion;
    const normalizationVersion = resources.text.normalizationVersion;
    this.text = {
      normalizationVersion,
      fold: value => this.active().text.fold(value),
      queryTerms: value => this.active().text.queryTerms(value),
      displayTitle: (body, quote, fallback) => this.active().text.displayTitle(body, quote, fallback),
    };
    this.collation = {
      collationVersion,
      sortKey: value => this.active().collation.sortKey(value),
      close: () => this.close(),
    };
    this.ensureReady = async () => {
      if (this.closed) throw new NoteProjectionRuntimeError('note_query_runtime_closed');
    };
  }
  /** Retained no-op hook: system ICU opens in ~7 ms so no deferred warmup is required. */
  scheduleIdleWarmup(_delayMs = 1_500): void {}
  private active(): Resources {
    if (this.closed || this.resources === undefined) throw new NoteProjectionRuntimeError('note_query_runtime_closed');
    return this.resources;
  }
  close(): void {
    if (this.closed) return;
    this.closed = true;
    const resources = this.resources;
    this.resources = undefined;
    if (resources !== undefined) releaseResources(resources);
  }
  [Symbol.dispose](): void {this.close();}
}

export interface NodeNoteProjectionOptions {
  /** Optional explicit ICU shared library path (overrides platform default; used in tests). */
  readonly libraryPath?: string;
  readonly signal?: AbortSignal;
}

function loadProjectionResources(options: NodeNoteProjectionOptions = {}): Resources {
  options.signal?.throwIfAborted();
  let collation: NoteCollation;
  try {
    collation = openSystemIcuCollation(options.libraryPath === undefined ? {} : {libraryPath: options.libraryPath});
  } catch (cause) {
    throw new NoteProjectionRuntimeError('note_query_extension_unavailable', {cause});
  }
  try {
    options.signal?.throwIfAborted();
    return {collation, text: createNoteTextProjection()};
  } catch (cause) {
    try {collation.close();} catch { /* preserve initialization cause */}
    throw cause;
  }
}

export async function openNoteProjectionRuntime(options: NodeNoteProjectionOptions = {}): Promise<NodeNoteProjectionRuntime> {
  return new NodeNoteProjectionRuntime(loadProjectionResources(options));
}

/**
 * Synchronous-fast entry point retained for bootstrap callers; system ICU
 * initializes in ~7 ms without DuckDB-WASM or external extension caches.
 */
export function openDeferredNoteProjectionRuntime(options: NodeNoteProjectionOptions = {}): NodeNoteProjectionRuntime {
  return new NodeNoteProjectionRuntime(loadProjectionResources(options));
}
