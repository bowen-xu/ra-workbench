// Node ownership adapter for docling-pdf's bounded std::sync::mpsc channels.
// Capacity, receiver-drop backpressure and explicit producer join belong to the
// original scheduler. This channel does not cancel an in-flight page operation.
export type TryReceive<T> = {kind: 'item'; value: T} | {kind: 'empty'} | {kind: 'closed'};
interface Sender<T> {value: T; resolve(): void; reject(cause: Error): void;}
export class ChannelClosed extends Error {constructor() {super('page channel closed'); this.name = 'ChannelClosed';}}
export class BoundedChannel<T> {
  private readonly queue: T[] = [];
  private readonly senders: Sender<T>[] = [];
  private readonly receivers: ((item: TryReceive<T>) => void)[] = [];
  private producerOpen = true;
  private receiverOpen = true;
  constructor(readonly capacity: number) {
    if (!Number.isSafeInteger(capacity) || capacity < 1) throw new RangeError('channel capacity must be a positive integer');
  }
  async send(value: T): Promise<void> {
    if (!this.receiverOpen || !this.producerOpen) throw new ChannelClosed();
    const receiver = this.receivers.shift();
    if (receiver !== undefined) {receiver({kind: 'item', value}); return;}
    if (this.queue.length < this.capacity) {this.queue.push(value); return;}
    await new Promise<void>((resolve, reject) => this.senders.push({value, resolve, reject}));
  }
  tryReceive(): TryReceive<T> {
    if (!this.receiverOpen) return {kind: 'closed'};
    if (this.queue.length !== 0) {
      const value = this.queue.shift()!;
      const sender = this.senders.shift();
      if (sender !== undefined) {this.queue.push(sender.value); sender.resolve();}
      return {kind: 'item', value};
    }
    return this.producerOpen ? {kind: 'empty'} : {kind: 'closed'};
  }
  async receiveItem(): Promise<TryReceive<T>> {
    const item = this.tryReceive();
    if (item.kind !== 'empty') return item;
    return new Promise(resolve => this.receivers.push(resolve));
  }
  async receive(): Promise<T | null> {
    const item = await this.receiveItem();
    return item.kind === 'item' ? item.value : null;
  }
  closeProducer(): void {
    this.producerOpen = false;
    for (const sender of this.senders.splice(0)) sender.reject(new ChannelClosed());
    if (this.queue.length === 0) for (const receiver of this.receivers.splice(0)) receiver({kind: 'closed'});
  }
  closeReceiver(): void {
    this.receiverOpen = false;
    this.queue.length = 0;
    for (const sender of this.senders.splice(0)) sender.reject(new ChannelClosed());
    for (const receiver of this.receivers.splice(0)) receiver({kind: 'closed'});
  }
}
