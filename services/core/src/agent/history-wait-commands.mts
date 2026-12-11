// Original core/agent/history_wait_commands.rs, c54f796. Resources are owned by the invoking webview/window.
import type { AgentSessionService } from './service.mts';
import { SessionCommandError, waitForHistory, type WaitRequest, type WaitResponse } from './session-commands.mts';
/** Adapter of the original typed ResourceTable; IPC registration supplies the actual webview and window tables. */

export interface WaitResourceTable {
  entries(): Iterable<readonly [number, object]>;
  add(resource: object): number;
  get(id: number): object | undefined;
  take(id: number): object | undefined;
}

export interface HistoryWaitWebview {
  resources: WaitResourceTable;
  windowResources: WaitResourceTable;
}

export class HistoryWaitResource implements Disposable {
  readonly lifetime = new AbortController();
  cancel(): void {
    this.lifetime.abort();
  }
  [Symbol.dispose](): void {
    this.cancel();
  }
}

export class WindowWaitState {
  closed = false;
  resources: WeakRef<HistoryWaitResource>[] = [];
}

export class WindowWaits {
  readonly state = new WindowWaitState();
  track(resource: WeakRef<HistoryWaitResource>): void {
    const state = this.state;
    if (state.closed) {
      resource.deref()?.cancel();
      return;
    }
    state.resources = state.resources.filter(saved => saved.deref() !== undefined);
    state.resources.push(resource);
  }
  markClosed(): void {
    const state = this.state;
    state.closed = true;
    const resources = state.resources;
    state.resources = [];
    for (const resource of resources)
      resource.deref()?.cancel();
  }
}

export function windowWaits(table: WaitResourceTable): WindowWaits {
  for (const [, resource] of table.entries()) {
    if (resource instanceof WindowWaits)
      return resource;
  }
  const owner = new WindowWaits();
  table.add(owner);
  return owner;
}

export function closeWindow(table: WaitResourceTable): void {
  windowWaits(table).markClosed();
}

export function create(table: WaitResourceTable): number {
  return table.add(new HistoryWaitResource());
}

export function subscribe(table: WaitResourceTable, id: number): {
  lifetime: AbortSignal;
  owner: WeakRef<HistoryWaitResource>;
} | null {
  const resource = table.get(id);
  return resource instanceof HistoryWaitResource ? { lifetime: resource.lifetime.signal, owner: new WeakRef(resource) } : null;
}

export function finish(table: WaitResourceTable, id: number, owner: WeakRef<HistoryWaitResource>): void {
  const current = table.get(id);
  if (current instanceof HistoryWaitResource && current === owner.deref()) {
    cancel(table, id);
  }
}

export function cancel(table: WaitResourceTable, id: number): void {
  if (!(table.get(id) instanceof HistoryWaitResource))
    return;
  const resource = table.take(id);
  if (resource instanceof HistoryWaitResource)
    resource.cancel();
}

export async function untilCancelled<T>(lifetime: AbortSignal, future: (signal: AbortSignal) => Promise<T>): Promise<{
  value: T;
} | null> {
  if (lifetime.aborted)
    return null;
  // Signal is consumed by the actual long poll. Its cancellation must release the notice receiver and waiter admission.
  // No detached Promise.race: the original dropped Future is represented by the owned abortable operation.
  try {
    const value = await future(lifetime);
    return lifetime.aborted ? null : { value };
  } catch (cause) {
    if (lifetime.aborted)
      return null;
    throw cause;
  }
}

export function agentCreateHistoryWait(webview: HistoryWaitWebview): number {
  const id = create(webview.resources), resource = webview.resources.get(id);
  if (resource instanceof HistoryWaitResource) {
    windowWaits(webview.windowResources).track(new WeakRef(resource));
  }
  return id;
}

export function agentCancelHistoryWait(webview: HistoryWaitWebview, resourceId: number): void {
  cancel(webview.resources, resourceId);
}

export async function agentWaitForHistoryCancellable(webview: HistoryWaitWebview, service: AgentSessionService, request: WaitRequest, resourceId: number): Promise<WaitResponse> {
  const subscribed = subscribe(webview.resources, resourceId);
  if (subscribed === null)
    throw new SessionCommandError('Cancelled');
  let result;
  try {
    result = await untilCancelled(subscribed.lifetime, signal => waitForHistory(service, request, signal));
  } finally {
    finish(webview.resources, resourceId, subscribed.owner);
  }
  if (result === null)
    throw new SessionCommandError('Cancelled');
  return result.value;
}
