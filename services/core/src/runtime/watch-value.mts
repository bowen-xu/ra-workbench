/** One retained watch value: receiver disposal and sender closure are distinct events. */
export class WatchValue<Value> {
  private readonly listeners = new Set<(value: Value) => void>();
  private readonly closedListeners = new Set<() => void>();
  private closed = false;
  private value: Value;
  constructor(value: Value) {this.value = value;}
  borrow(): Value {return this.value;}
  isClosed(): boolean {return this.closed;}
  sendReplace(value: Value): Value {
    if (this.closed) throw new Error('watch sender is closed');
    const previous = this.value; this.value = value;
    for (const listener of this.listeners) listener(value);
    return previous;
  }
  subscribe(listener: (value: Value) => void): Disposable {
    if (!this.closed) this.listeners.add(listener);
    return {[Symbol.dispose]: () => {this.listeners.delete(listener);}};
  }
  subscribeClosed(listener: () => void): Disposable {
    let active = true;
    if (this.closed) queueMicrotask(() => {if (active) listener();});
    else this.closedListeners.add(listener);
    return {[Symbol.dispose]: () => {active = false; this.closedListeners.delete(listener);}};
  }
  close(): void {
    if (this.closed) return;
    this.closed = true; this.listeners.clear();
    try {for (const listener of this.closedListeners) listener();}
    finally {this.closedListeners.clear();}
  }
}
