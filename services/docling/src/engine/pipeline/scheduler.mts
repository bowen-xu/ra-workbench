// Adapted from docling-pdf 2.45.7, lib.rs run_pool/render_ahead and buffered/
// streaming conversion schedules (MIT, Artem Kustikov). See THIRD_PARTY_NOTICES.
import {beforeRenderSend, stopBeforeConsume, drainStoppedPool} from '../../patches/buffered-cancellation.mts';
import {capture, isTimeout, PdfError, type Result} from '../error.mts';
import {BoundedChannel} from './channel.mts';

export const RENDER_AHEAD = 2;
export const MAX_DEFERRED_PAGES = 2;
export type Indexed<Page> = readonly [index: number, page: Page];
export type PageWalk<Page> = (deliver: (index: number, total: number, page: Page) => Promise<void>) => Promise<void>;
export type Staged<Prepared, Output> = {kind: 'done'; output: Output} | {kind: 'needsTables'; prepared: Prepared};
export interface PoolWorker<Page, Prepared, Rows, Output> {
  tableRowsTry(page: Page, prepared: Prepared): Promise<Rows | null>;
  tableRowsBlocking(page: Page, prepared: Prepared): Promise<Rows>;
  completePage(index: number, page: Page, prepared: Prepared, rows: Rows): Promise<Output>;
  processBatch(batch: readonly Indexed<Page>[]): Promise<Result<Staged<Prepared, Output>>[]>;
}
export interface ScheduleOptions {
  deadline: number | null;
  cancel: AbortSignal | null;
  layoutBatch: number;
  now?: () => number;
}
export interface BufferedPages<Output> {
  pages: (readonly [index: number, output: Output])[];
  done: number;
  timedOut: boolean;
}

/** Exact parked-TableFormer loop: retry oldest slots, batch only available work,
 * cap parked bitmaps, then block on the oldest table rather than the renderer. */
export async function runPool<Page, Prepared, Rows, Output>(worker: PoolWorker<Page, Prepared, Rows, Output>,
  work: BoundedChannel<Indexed<Page>>, options: ScheduleOptions,
  deliver: (index: number, result: Result<Output>) => boolean | Promise<boolean>): Promise<void> {
  const deferred: {index: number; page: Page; prepared: Prepared}[] = [];
  for (;;) {
    if (stopBeforeConsume(options.deadline, options.cancel, options.now)) {
      await drainStoppedPool(deferred, work, (index, outcome) => deliver(index, {ok: false, error: outcome.error}));
      return;
    }
    let index = 0;
    while (index < deferred.length) {
      const parked = deferred[index]!;
      const rows = await worker.tableRowsTry(parked.page, parked.prepared);
      if (rows !== null) {
        deferred.splice(index, 1);
        const output = await capture(() => worker.completePage(parked.index, parked.page, parked.prepared, rows));
        if (!await deliver(parked.index, output)) return;
      } else index++;
    }
    const batch: Indexed<Page>[] = [];
    let closed = false;
    // JavaScript does not suspend between the first resolved receive and the
    // opportunistic drain: this is the original receiver mutex's short scope.
    const first = deferred.length === 0 ? await work.receiveItem() : work.tryReceive();
    if (first.kind === 'item') {
      batch.push(first.value);
      while (batch.length < options.layoutBatch) {
        const next = work.tryReceive();
        if (next.kind !== 'item') break;
        batch.push(next.value);
      }
    } else if (first.kind === 'closed') closed = true;
    if (batch.length === 0) {
      const parked = deferred.shift();
      if (parked !== undefined) {
        const output = await capture(async () => {
          const rows = await worker.tableRowsBlocking(parked.page, parked.prepared);
          return worker.completePage(parked.index, parked.page, parked.prepared, rows);
        });
        if (!await deliver(parked.index, output)) return;
        continue;
      }
      if (closed) return;
      continue;
    }
    const outputs = await worker.processBatch(batch);
    if (outputs.length !== batch.length) throw new PdfError('Layout', 'layout batch returned a different page count');
    for (let offset = 0; offset < batch.length; offset++) {
      const [pageIndex, page] = batch[offset]!, result = outputs[offset]!;
      let delivered: boolean;
      if (!result.ok) delivered = await deliver(pageIndex, result);
      else if (result.value.kind === 'done') delivered = await deliver(pageIndex, {ok: true, value: result.value.output});
      else if (deferred.length < MAX_DEFERRED_PAGES) {
        deferred.push({index: pageIndex, page, prepared: result.value.prepared});
        delivered = true;
      } else {
        const prepared = result.value.prepared;
        const output = await capture(async () => {
          const rows = await worker.tableRowsBlocking(page, prepared);
          return worker.completePage(pageIndex, page, prepared, rows);
        });
        delivered = await deliver(pageIndex, output);
      }
      if (!delivered) return;
    }
  }
}

/** Serial PDF renderer / primary inference overlap, two queued pages maximum.
 * Receiver errors win over render errors; receiver drop always joins the walk. */
export async function renderAhead<Page>(walk: PageWalk<Page>, deadline: number | null, cancel: AbortSignal | null,
  consume: (index: number, page: Page) => Promise<void>, now?: () => number): Promise<boolean> {
  const pages = new BoundedChannel<Indexed<Page>>(RENDER_AHEAD);
  const rendering = capture(async () => {
    try {
      await walk(async (index, _total, page) => {
        beforeRenderSend(deadline, cancel, now);
        try {await pages.send([index, page]);} catch (cause) {throw new PdfError('Pdfium', 'page channel closed', {cause});}
      });
    } finally {pages.closeProducer();}
  });
  let timedOut = false;
  let failed: Result<void> = {ok: true, value: undefined};
  try {
    for (;;) {
      const page = await pages.receive();
      if (page === null) break;
      if (stopBeforeConsume(deadline, cancel, now)) {timedOut = true; break;}
      failed = await capture(() => consume(page[0], page[1]));
      if (!failed.ok) break;
    }
  } finally {pages.closeReceiver();}
  const rendered = await rendering;
  if (!failed.ok) throw failed.error;
  if (rendered.ok) return timedOut;
  if (isTimeout(rendered.error) || timedOut) return true;
  throw rendered.error;
}

/** Original buffered parallel schedule: bounded rendered bitmaps, independent
 * workers, first-error retention, page-order reconstruction after every join. */
export async function bufferedParallel<Page, Prepared, Rows, Output>(walk: PageWalk<Page>,
  workers: readonly PoolWorker<Page, Prepared, Rows, Output>[], selected: number,
  options: ScheduleOptions, progress: ((done: number, selected: number) => void) | null): Promise<BufferedPages<Output>> {
  const work = new BoundedChannel<Indexed<Page>>(workers.length * Math.max(options.layoutBatch, 2));
  const pages: (readonly [number, Output])[] = [];
  let firstError: Result<void> = {ok: true, value: undefined}, done = 0, timedOut = false;
  const failed = (error: unknown): void => {if (firstError.ok) firstError = {ok: false, error};};
  const running = workers.map(worker => capture(() => runPool(worker, work, options, (index, result) => {
    if (result.ok) {pages.push([index, result.value]); done++; progress?.(done, selected);}
    else if (isTimeout(result.error)) timedOut = true;
    else failed(result.error);
    return true;
  })).then(result => {
    if (!result.ok) {failed(result.error); work.closeReceiver();}
  }));
  const rendered = await capture(() => walk(async (index, _total, page) => {
    beforeRenderSend(options.deadline, options.cancel, options.now);
    try {await work.send([index, page]);} catch (cause) {throw new PdfError('Pdfium', 'page-worker channel closed', {cause});}
  }));
  work.closeProducer();
  if (!rendered.ok) {
    if (isTimeout(rendered.error)) timedOut = true;
    else failed(rendered.error);
  }
  await Promise.all(running);
  if (!firstError.ok) throw firstError.error;
  pages.sort((a, b) => a[0] - b[0]);
  return {pages, done: pages.length, timedOut};
}

/** Original streaming pool collector. A deadline hole ends the ordered prefix;
 * errors/emit failures keep draining bounded channels before worker restoration. */
export async function streamingParallel<Page, Prepared, Rows, Output>(walk: PageWalk<Page>,
  workers: readonly PoolWorker<Page, Prepared, Rows, Output>[], firstPage: number,
  options: ScheduleOptions, emit: (index: number, output: Output) => Promise<void>): Promise<{done: number; timedOut: boolean}> {
  const work = new BoundedChannel<Indexed<Page>>(workers.length * Math.max(options.layoutBatch, 2));
  const results = new BoundedChannel<Result<readonly [number, Output]>>(workers.length * 2);
  // Streaming in the pinned source deliberately passes no cancellation flag;
  // buffered API cancellation is installed by convert_outcome only.
  const streaming = {...options, cancel: null};
  const running = workers.map(worker => capture(() => runPool(worker, work, streaming, async (index, result) => {
    try {await results.send(result.ok ? {ok: true, value: [index, result.value]} : result); return true;}
    catch {return false;}
  })).then(async result => {if (!result.ok) await results.send(result);}));
  const rendering = capture(async () => {
    try {
      const result = await capture(() => walk(async (index, _total, page) => {
        beforeRenderSend(options.deadline, null, options.now);
        try {await work.send([index, page]);} catch (cause) {throw new PdfError('Pdfium', 'page-worker channel closed', {cause});}
      }));
      if (!result.ok) await results.send(result);
    } finally {work.closeProducer();}
  });
  const joined = Promise.all([...running, rendering]).then(() => {results.closeProducer();});
  const buffer = new Map<number, Output>();
  let next = firstPage, done = 0, timedOut = false;
  let firstError: Result<void> = {ok: true, value: undefined};
  try {
    for (;;) {
      const result = await results.receive();
      if (result === null) break;
      if (!result.ok) {
        if (isTimeout(result.error)) timedOut = true;
        else if (firstError.ok) firstError = result;
        continue;
      }
      buffer.set(result.value[0], result.value[1]);
      if (!firstError.ok) continue;
      while (buffer.has(next)) {
        const output = buffer.get(next)!;
        buffer.delete(next);
        const emitted = await capture(() => emit(next, output));
        if (!emitted.ok) {firstError = emitted; break;}
        next++; done++;
      }
    }
    if (timedOut && buffer.size !== 0) buffer.clear();
  } finally {
    // No detached Promise/renderer/worker: completion restores the same pool.
    await joined;
    results.closeReceiver();
  }
  if (!firstError.ok) throw firstError.error;
  return {done, timedOut};
}
