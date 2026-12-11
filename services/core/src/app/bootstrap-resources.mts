import {AppStore} from '../storage/app-store.mts';
import type {AppStoreApplication} from '../storage/application.mts';
import type {AppStoreSources} from '../storage/ports.mts';
import {openDeferredNoteProjectionRuntime, openNoteProjectionRuntime, type NodeNoteProjectionOptions, type NodeNoteProjectionRuntime} from '../notes/catalog/node-runtime.mts';

/** The original application owns SQL. Its Node projection callbacks borrow one
 * warmed runtime, which must outlive startup, every connection and shutdown. */
export class BootstrapResources implements AsyncDisposable {
  private projection: NodeNoteProjectionRuntime | undefined;
  private store: AppStore | undefined;
  private opening: Promise<AppStore> | undefined;
  private closing: Promise<void> | undefined;
  private readonly background: AsyncDisposable[] = [];
  private stoppingBackground: Promise<void> | undefined;

  startBackground(create: () => AsyncDisposable): void {
    if (this.closing !== undefined || this.stoppingBackground !== undefined) throw new Error('CORE_BOOTSTRAP_RESOURCES_CLOSED');
    this.background.push(create());
  }

  stopBackground(): Promise<void> {return this.stoppingBackground ??= this.drainBackground();}
  private async drainBackground(): Promise<void> {
    const stopped = await Promise.allSettled(this.background.map(async task => {await task[Symbol.asyncDispose]();}));
    const failures = stopped.filter(result => result.status === 'rejected').map(result => result.reason);
    if (failures.length) throw new AggregateError(failures, 'CORE_BOOTSTRAP_BACKGROUND_CLOSE_FAILED');
  }

  startProjectionWarmup(options?: NodeNoteProjectionOptions): void {
    if (this.closing !== undefined || this.stoppingBackground !== undefined || this.projection !== undefined) return;
    this.projection = openDeferredNoteProjectionRuntime(options);
  }
  scheduleProjectionIdleWarmup(delayMs = 1_500): void {
    if (this.closing !== undefined || this.stoppingBackground !== undefined) return;
    this.projection?.scheduleIdleWarmup(delayMs);
  }
  ensureProjectionReady(): Promise<void> {
    return this.projection?.ensureReady() ?? Promise.resolve();
  }
  openStore(app: AppStoreApplication, sources: AppStoreSources, projectionOptions?: NodeNoteProjectionOptions): Promise<AppStore> {
    if (this.closing !== undefined || this.stoppingBackground !== undefined) return Promise.reject(new Error('CORE_BOOTSTRAP_RESOURCES_CLOSED'));
    if (this.opening !== undefined) return Promise.reject(new Error('CORE_BOOTSTRAP_STORE_ALREADY_OPENED'));
    this.opening = this.createStore(app, sources, projectionOptions);
    return this.opening;
  }
  private async createStore(app: AppStoreApplication, sources: AppStoreSources, options?: NodeNoteProjectionOptions): Promise<AppStore> {
    if (options?.libraryPath !== undefined || options?.signal !== undefined) {
      this.projection = await openNoteProjectionRuntime(options);
    } else {
      this.projection ??= await openNoteProjectionRuntime(options);
    }
    this.store = await AppStore.open(app, {...sources, noteProjectionRuntime: this.projection});
    return this.store;
  }
  [Symbol.asyncDispose](): Promise<void> {return this.closing ??= this.close();}
  private async close(): Promise<void> {
    // An accepted open settles before teardown. Its caller retains the original
    // open failure; teardown releases any resources acquired before that failure.
    await this.opening?.catch(() => undefined);
    let backgroundFailure: {cause: unknown} | undefined;
    try {await this.stopBackground();} catch (cause) {backgroundFailure = {cause};}
    try {
      if (this.store !== undefined) {
        await this.store.sharedAgentConnection().close();
        await this.store.releaseDataEnvironment();
        this.store = undefined;
      }
      // A failed SQL close must leave its borrowed callbacks' runtime alive.
      this.projection?.close();
      this.projection = undefined;
    } catch (cause) {
      if (backgroundFailure !== undefined) throw new AggregateError([backgroundFailure.cause, cause], 'CORE_BOOTSTRAP_CLOSE_FAILED', {cause});
      throw cause;
    }
    if (backgroundFailure !== undefined) throw backgroundFailure.cause;
  }
}
