// Node ownership adapter for the original SharedTables/EnrichSlot Arc<Mutex>
// in docling-pdf/lib.rs:670-718. Each Pipeline owns exactly one of each slot.
export class MutexGuard implements Disposable {
  private released = false;
  constructor(private readonly unlock: () => void) {}
  [Symbol.dispose](): void {if (!this.released) {this.released = true; this.unlock();}}
}
export class EngineMutex {
  private locked = false;
  private readonly waiting: ((guard: MutexGuard) => void)[] = [];
  tryLock(): MutexGuard | null {
    if (this.locked) return null;
    this.locked = true; return this.guard();
  }
  async lock(): Promise<MutexGuard> {
    const guard = this.tryLock(); if (guard !== null) return guard;
    return new Promise(resolve => this.waiting.push(resolve));
  }
  private guard(): MutexGuard {
    return new MutexGuard(() => {const next = this.waiting.shift(); if (next === undefined) this.locked = false; else next(this.guard());});
  }
}
type SlotState<Model> = {kind: 'unloaded'} | {kind: 'ready'; model: Model} | {kind: 'missing'};
export interface OwnedModel {close(): Promise<void>;}
export class SharedModelSlot<Model extends OwnedModel> {
  private readonly mutex = new EngineMutex();
  private state: SlotState<Model> = {kind: 'unloaded'};
  private closed = false;
  constructor(private readonly loadModel: () => Promise<Model | null>, private readonly warning: (cause: unknown) => void) {}
  private async load(): Promise<Model | null> {
    if (this.closed) throw new Error('Docling model slot is closed');
    if (this.state.kind === 'unloaded') {
      try {const model = await this.loadModel(); this.state = model === null ? {kind: 'missing'} : {kind: 'ready', model};}
      catch (cause) {this.warning(cause); this.state = {kind: 'missing'};}
    }
    return this.state.kind === 'ready' ? this.state.model : null;
  }
  async use<Value>(operation: (model: Model | null) => Promise<Value>): Promise<Value> {
    const guard = await this.mutex.lock();
    try {return await operation(await this.load());} finally {guard[Symbol.dispose]();}
  }
  /** null means another worker owns the mutex, rather than a missing model. */
  tryUse<Value>(operation: (model: Model | null) => Promise<Value>): Promise<Value> | null {
    const guard = this.mutex.tryLock(); if (guard === null) return null;
    return (async () => {try {return await operation(await this.load());} finally {guard[Symbol.dispose]();}})();
  }
  async warmUp(): Promise<void> {await this.use(async () => undefined);}
  async close(): Promise<void> {
    const guard = await this.mutex.lock();
    try {
      if (this.closed) return;
      this.closed = true;
      const state = this.state; this.state = {kind: 'missing'};
      if (state.kind === 'ready') await state.model.close();
    } finally {guard[Symbol.dispose]();}
  }
}
