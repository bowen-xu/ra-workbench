import type { AppStore } from '../storage/app-store.mts';
import { observeActivePdfHash } from './attachment-questions.mts';
import { DoclingError } from './error.mts';
import type { DoclingServiceManager } from './manager.mts';
import type { DoclingParseRunDetail, JsonValue } from './model.mts';
import * as repository from './repository.mts';
import { convert } from './parse.mts';
import { ParseControl } from './task-control.mts';
import { ParseTasks } from './tasks.mts';

export interface AttachmentParser {
  identity?(): string | null | Promise<string | null>;
  parseControlled?(store: AppStore, item: string, attachment: string, control: ParseControl): Promise<DoclingParseRunDetail>;
  parse(store: AppStore, item: string, attachment: string): Promise<DoclingParseRunDetail>;
}
class NativeParser implements AttachmentParser {
  constructor(private readonly manager: DoclingServiceManager) {}
  identity(): Promise<string> { return this.manager.modelIdentity(); }
  parseControlled(store: AppStore, item: string, attachment: string, control: ParseControl): Promise<DoclingParseRunDetail> {
    return convert(store, this.manager, item, attachment, control);
  }
  parse(store: AppStore, item: string, attachment: string): Promise<DoclingParseRunDetail> {
    return convert(store, this.manager, item, attachment, new ParseControl());
  }
}
interface Flight { future: Promise<DoclingParseRunDetail>; control: ParseControl; waiters: number }
type FlightKey = readonly [string, string, string, string | null];

/** Exact-version preparation shared by reading and conversation tools. */
export class DoclingPreparation {
  readonly tasks = new ParseTasks();
  private readonly flights = new Map<string, Flight>();
  private constructor(private readonly parser: AttachmentParser) {}
  static new(manager: DoclingServiceManager): DoclingPreparation { return new DoclingPreparation(new NativeParser(manager)); }
  static withParser(parser: AttachmentParser): DoclingPreparation { return new DoclingPreparation(parser); }
  async ensure(store: AppStore, item: string, attachment: string, signal?: AbortSignal): Promise<DoclingParseRunDetail> {
    if (signal === undefined) return this.prepare(store, item, attachment, false);
    // An abandoned reader owns only its waiter, never the shared conversion.
    // The last waiter confirms cancellation after the same page-boundary drain
    // used by the original controlled preparation path.
    const observer = new ParseControl();
    const cancel = (): void => observer.cancel();
    signal.addEventListener('abort', cancel, {once: true});
    if (signal.aborted) cancel();
    try { return await this.prepareControlled(store, item, attachment, false, observer); }
    finally { signal.removeEventListener('abort', cancel); }
  }
  prepare(store: AppStore, item: string, attachment: string, force: boolean): Promise<DoclingParseRunDetail> {
    return this.prepareControlled(store, item, attachment, force);
  }
  async prepareControlled(store: AppStore, item: string, attachment: string, force: boolean, observer?: ParseControl): Promise<DoclingParseRunDetail> {
    if (observer?.isCancelled()) throw new DoclingError('Cancelled');
    const hash = await currentHash(store, item, attachment);
    const identity = await this.parser.identity?.() ?? null;
    // Rust captured these synchronously. Node may suspend while reading them;
    // a caller cancelled during that prefix must not admit a new flight.
    if (observer?.isCancelled()) throw new DoclingError('Cancelled');
    const key: FlightKey = [item, attachment, hash, identity];
    const mapKey = JSON.stringify(key);
    let flight = this.flights.get(mapKey);
    if (!flight) {
      const control = new ParseControl();
      flight = { future: Promise.resolve().then(() => this.conversion(store, key, force, control)), control, waiters: 0 };
      this.flights.set(mapKey, flight);
    }
    flight.waiters += 1;
    const shared = flight;
    let active = true;
    const detach = (): boolean => {
      if (!active) return false;
      active = false; shared.waiters -= 1;
      if (shared.waiters !== 0) return false;
      shared.control.cancel();
      return true;
    };
    let outcome: { run: DoclingParseRunDetail } | { error: unknown };
    try {
      // Concurrent callers share success and failure. No completed result or PDF
      // body is retained once the last waiter has released this exact flight.
      const completed = shared.future.then(run => ({ run }), error => ({ error }));
      if (observer) {
        observer.follow(shared.control);
        const result = await Promise.race([completed, observer.cancelled().then(() => ({ cancelled: true as const }))]);
        if ('cancelled' in result) {
          if (detach()) await completed; // Last cancellation waits for current page work to stop.
          outcome = { error: new DoclingError('Cancelled') };
        } else outcome = result;
      } else outcome = await completed;
      if (await currentHash(store, item, attachment) !== hash) throw new DoclingError('Attachment', '解析期间 PDF 版本已变化，请重试');
      if ((await this.parser.identity?.() ?? null) !== identity) throw new DoclingError('Models', '解析期间模型已更新，请重试');
      if ('error' in outcome) throw outcome.error;
      return structuredClone(outcome.run);
    } finally {
      detach();
      // Like the original weak map, retain the flight while a last cancelled
      // waiter is still draining its shared future. A later reader cannot
      // overlap that conversion by creating a second initializer.
      if (shared.waiters === 0 && this.flights.get(mapKey) === shared) this.flights.delete(mapKey);
    }
  }
  private async conversion(store: AppStore, key: FlightKey, force: boolean, control: ParseControl): Promise<DoclingParseRunDetail> {
    const [item, attachment, hash, identity] = key;
    if (!force) {
      const run = await cached(store, item, attachment, hash, identity);
      if (run) return run;
    }
    const run = await (this.parser.parseControlled?.(store, item, attachment, control) ?? this.parser.parse(store, item, attachment));
    const runtime = field(run.rawResponse, 'runtime');
    if (identity !== null && field(runtime, 'identity') !== identity) throw new DoclingError('Models', '解析模型版本与请求不一致，请重试');
    if (run.contentSha256 !== hash || await currentHash(store, item, attachment) !== hash) throw new DoclingError('Attachment', '解析期间 PDF 版本已变化，请重试');
    return run;
  }
}
function field(value: JsonValue | undefined, name: string): JsonValue | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Readonly<Record<string, JsonValue>>)[name] : undefined;
}
async function currentHash(store: AppStore, item: string, attachment: string): Promise<string> {
  const observed = await observeActivePdfHash(store, item, attachment);
  if (observed !== undefined) return observed;
  const guard = await store.connection();
  try {
    const row = await guard.raw.get<{ content_sha256: string }>(`select a.content_sha256 from attachments a
      join bibliographic_items i on i.id=a.item_id where a.id=?1 and i.id=?2 and i.trashed_at is null and a.attachment_kind='pdf'`, [attachment, item]);
    if (!row) throw new DoclingError('Attachment', 'PDF 附件已不可用或不属于当前文献');
    return row.content_sha256;
  } catch (cause) { if (cause instanceof DoclingError) throw cause; throw new DoclingError('Database', String(cause), { cause }); }
  finally { await guard.close(); }
}
export async function cached(store: AppStore, item: string, attachment: string, hash: string, identity: string | null): Promise<DoclingParseRunDetail | null> {
  const guard = await store.connection();
  try {
    const row = await guard.raw.get<{ id: string }>(`select id from docling_parse_runs where item_id=?1 and attachment_id=?2
      and content_sha256=?3 and parse_status in ('success','partial_success') and json_content is not null and json_content != 'null'
      and (?4 is null or json_extract(raw_response, '$.runtime.identity')=?4) order by finished_at desc,id desc limit 1`,
    [item, attachment, hash, identity]);
    return row ? await repository.getParseRun(guard.raw, row.id) : null;
  } catch (cause) { if (cause instanceof DoclingError) throw cause; throw new DoclingError('Database', String(cause), { cause }); }
  finally { await guard.close(); }
}

// Same Core bindings used by the original in-module regression tests.
export {currentHash};
