import { getAppRuntime } from "./appRuntime";
import {desktopBridge} from './desktopTransport';
let nextSubscription = 1;

export interface PlatformEvent<T = unknown> { readonly event: string; readonly id: number; readonly payload: T; }
export type EventCallback<T> = (event: PlatformEvent<T>) => void;
export type UnlistenFn = () => void;
export interface PlatformEvents {
  listen<T>(name: string, handler: EventCallback<T>): Promise<UnlistenFn>;
}

/** Production subscribers share one event port with the isolated native preview. */
export function listen<T>(name: string, handler: EventCallback<T>): Promise<UnlistenFn> {
  const runtime = getAppRuntime();
  if (runtime.events) return runtime.events.listen(name, handler);
  const bridge = runtime.mode === 'desktop' ? desktopBridge() : undefined;
  if (bridge) {const id = nextSubscription++; return bridge.listen(name, event => {
    const payload: unknown = JSON.parse(event.json); handler({event: event.event, id, payload: payload as T});
  });}
  if (runtime.mode === "desktop") return Promise.reject(new Error(`桌面事件桥不可用：${name}`));
  if (runtime.mode === "preview") return Promise.reject(new Error(`预览未覆盖平台事件：${name}`));
  return Promise.resolve(() => {});
}
