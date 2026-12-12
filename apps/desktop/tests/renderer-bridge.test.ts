// @vitest-environment happy-dom
import {afterEach, expect, it, vi} from 'vitest';
import type {BrowserWindow, IpcMainInvokeEvent, IpcMainEvent} from 'electron';
import {ElectronRendererBridge} from '../src/main/renderer-bridge.js';

const ipc = vi.hoisted(() => ({handle: vi.fn(), on: vi.fn(), removeHandler: vi.fn(), removeListener: vi.fn()}));
vi.mock('electron', () => ({ipcMain: ipc}));
let bridge: ElectronRendererBridge | undefined;
afterEach(() => {bridge?.dispose(); bridge = undefined; vi.clearAllMocks();});
function fixture() {
  const frame = {origin: 'ra-workbench://app'};
  const contents = {mainFrame: frame, on: vi.fn(), removeListener: vi.fn(), send: vi.fn(), setZoomFactor: vi.fn()};
  const window = {webContents: contents, isDestroyed: () => false, on: vi.fn(), once: vi.fn(), removeListener: vi.fn(), hide: vi.fn(), show: vi.fn(), focus: vi.fn(), isVisible: () => true, setWindowButtonPosition: vi.fn()};
  const core = {openWebview: vi.fn(async () => 'scope'), closeWebview: vi.fn(), invoke: vi.fn(async (_scope: string, command: string, _bytes: Uint8Array) => ({requestId: 'request', command, ok: true as const, result: {kind: 'json' as const, bytes: new TextEncoder().encode('{"revision":9007199254740993}')}}))};
  const owner = new ElectronRendererBridge(window as unknown as BrowserWindow, core); bridge = owner;
  const event = {sender: contents, senderFrame: frame} as unknown as IpcMainInvokeEvent;
  function handler(channel: string): (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown {
    const value: unknown = ipc.handle.mock.calls.find(call => call[0] === channel)?.[1];
    if (typeof value !== 'function') throw new Error('handler missing');
    return value as (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown;
  }
  function unlisten(token: unknown) {
    const value: unknown = ipc.on.mock.calls.find(call => call[0] === 'desktop:unlisten')?.[1];
    if (typeof value !== 'function') throw new Error('unlisten missing'); value(event as unknown as IpcMainEvent, token);
  }
  function navigate() {
    const value: unknown = contents.on.mock.calls.find(call => call[0] === 'did-start-navigation')?.[1];
    if (typeof value !== 'function') throw new Error('navigation missing'); value({}, 'ra-workbench://app/index.html', false, true);
  }
  return {owner, core, contents, event, frame, handler, unlisten, navigate};
}
it('forwards original command bytes and denies a different frame before owner access', async () => {
  const {core, event, frame, handler} = fixture(), invoke = handler('desktop:invoke');
  expect(await invoke(event, 'read', '{"input":1}')).toEqual({requestId: 'request', command: 'read', ok: true, result: {kind: 'json', json: '{"revision":9007199254740993}'}});
  expect(new TextDecoder().decode(core.invoke.mock.calls[0]?.[2])).toBe('{"input":1}');
  await expect(invoke({...event, senderFrame: {...frame}} as IpcMainInvokeEvent, 'read', '{}')).rejects.toThrow('DESKTOP_IPC_DENIED');
  expect(core.invoke).toHaveBeenCalledTimes(1);
});
it('late cleanup from the old document cannot remove a new subscription of the same name', () => {
  const {owner, handler, event, contents, navigate, unlisten} = fixture(), listen = handler('desktop:listen');
  const old = listen(event, 'event'); navigate(); const current = listen(event, 'event'); expect(current).not.toBe(old);
  unlisten(old); owner.publish('event', new TextEncoder().encode('null'));
  expect(contents.send).toHaveBeenCalledExactlyOnceWith('desktop:event', {event: 'event', json: 'null'});
  unlisten(current); owner.publish('event', new TextEncoder().encode('null')); expect(contents.send).toHaveBeenCalledTimes(1);
});
it('window failures carry stable code and identity through a plain reply', () => {
  const {handler, event, contents} = fixture();
  expect(handler('desktop:window-zoom')(event, 7)).toMatchObject({ok: false, error: {code: 'DESKTOP_ZOOM_INVALID', requestId: expect.any(String)}});
  expect(contents.setZoomFactor).not.toHaveBeenCalled();
});
it('re-centers the native traffic lights when page zoom changes', () => {
  const {handler, event, contents} = fixture();
  const window = (bridge as unknown as {window: {setWindowButtonPosition: ReturnType<typeof vi.fn>}}).window;
  expect(handler('desktop:window-zoom')(event, 1.5)).toEqual({ok: true, value: undefined});
  expect(contents.setZoomFactor).toHaveBeenCalledWith(1.5);
  expect(window.setWindowButtonPosition).toHaveBeenCalledWith({x: 14, y: 19});
});
it('re-centers the native traffic lights when the rendered toolbar height changes', () => {
  const {handler, event} = fixture();
  const window = (bridge as unknown as {window: {setWindowButtonPosition: ReturnType<typeof vi.fn>}}).window;
  expect(handler('desktop:window-traffic-light-geometry')(event, {toolbarTop: 4, toolbarHeight: 48, zoomFactor: 1})).toEqual({ok: true, value: undefined});
  expect(window.setWindowButtonPosition).toHaveBeenCalledWith({x: 14, y: 20});
});
it('rejects unsafe native traffic-light geometry', () => {
  const {handler, event} = fixture();
  expect(handler('desktop:window-traffic-light-geometry')(event, {toolbarTop: 0, toolbarHeight: 0, zoomFactor: 1})).toMatchObject({ok: false, error: {code: 'DESKTOP_TRAFFIC_LIGHT_GEOMETRY_INVALID'}});
});
it.each([[0.8, 6], [1, 10], [1.25, 15]] as const)('keeps the native y center at %s zoom', (zoom, expectedY) => {
  const {handler, event} = fixture();
  const window = (bridge as unknown as {window: {setWindowButtonPosition: ReturnType<typeof vi.fn>}}).window;
  expect(handler('desktop:window-traffic-light-geometry')(event, {toolbarTop: 0, toolbarHeight: 36, zoomFactor: zoom})).toEqual({ok: true, value: undefined});
  expect(window.setWindowButtonPosition).toHaveBeenCalledWith({x: 14, y: expectedY});
});
it('reapplies the latest geometry after a native window state transition', () => {
  const {handler, event, owner} = fixture();
  const window = (bridge as unknown as {window: {setWindowButtonPosition: ReturnType<typeof vi.fn>}}).window;
  handler('desktop:window-traffic-light-geometry')(event, {toolbarTop: 0, toolbarHeight: 48, zoomFactor: 1});
  const refresh = (owner as unknown as {window: {on: ReturnType<typeof vi.fn>}}).window.on.mock.calls.find(([name]) => name === 'leave-full-screen')?.[1] as (() => void) | undefined;
  refresh?.();
  expect(window.setWindowButtonPosition).toHaveBeenCalledTimes(2);
  expect(window.setWindowButtonPosition).toHaveBeenLastCalledWith({x: 14, y: 16});
});
it('main readiness waits for the authorized current renderer subscription', async () => {
  const {owner, handler, event, frame} = fixture();
  let ready = false; const waiting = owner.whenSubscribed('app-quit-request').then(() => {ready = true;});
  await Promise.resolve(); expect(ready).toBe(false);
  expect(() => handler('desktop:listen')({...event, senderFrame: {...frame}} as IpcMainInvokeEvent, 'app-quit-request')).toThrow('DESKTOP_IPC_DENIED');
  expect(ready).toBe(false);
  handler('desktop:listen')(event, 'app-quit-request'); await waiting; expect(ready).toBe(true);
  await expect(owner.whenSubscribed('app-quit-request')).resolves.toBeUndefined();
});
it('navigation invalidates a pending readiness wait and the next document can subscribe', async () => {
  const {owner, handler, event, navigate} = fixture();
  const old = expect(owner.whenSubscribed('app-quit-request')).rejects.toThrow('DESKTOP_FRAME_REPLACED');
  navigate(); await old;
  const current = owner.whenSubscribed('app-quit-request'); handler('desktop:listen')(event, 'app-quit-request'); await current;
});
it('tracks active event subscriptions and reveals window via desktop:window-show', () => {
  const {owner, handler, event, unlisten} = fixture();
  expect(owner.hasSubscription('app-quit-request')).toBe(false);
  const token = handler('desktop:listen')(event, 'app-quit-request');
  expect(owner.hasSubscription('app-quit-request')).toBe(true);
  unlisten(token);
  expect(owner.hasSubscription('app-quit-request')).toBe(false);

  const window = (bridge as unknown as {window: {show: ReturnType<typeof vi.fn>; focus: ReturnType<typeof vi.fn>}}).window;
  expect(handler('desktop:window-show')(event)).toEqual({ok: true, value: undefined});
  expect(window.show).toHaveBeenCalledOnce();
  expect(window.focus).toHaveBeenCalledOnce();
});
