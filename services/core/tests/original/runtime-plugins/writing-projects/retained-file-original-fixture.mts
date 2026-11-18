/** Original test Mutex<bool>+Condvar gate, lowered to actual Node shared-memory wait/notify; never a completed fake. */
export class Gate {
  private readonly state = new Int32Array(new SharedArrayBuffer(4));
  wait(): void {while (Atomics.load(this.state, 0) === 0) Atomics.wait(this.state, 0, 0);}
  releaseAll(): void {Atomics.store(this.state, 0, 1); Atomics.notify(this.state, 0);}
}
