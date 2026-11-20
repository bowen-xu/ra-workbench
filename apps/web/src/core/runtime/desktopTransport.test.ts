/** @vitest-environment happy-dom */
import {afterEach, beforeEach, expect, it, vi} from 'vitest';
import type {DesktopBridge, DesktopEvent} from '../../../../desktop/src/shared/desktop-protocol';
import {getAppRuntime, selectAppRuntime} from './appRuntime';
import {invoke} from './platformCore';
import {listen} from './platformEvents';

const previous = getAppRuntime();
const nativeInvoke = vi.fn<DesktopBridge['invoke']>();
const nativeListen = vi.fn<DesktopBridge['listen']>();
const bridge: DesktopBridge = {protocolVersion: 2, invoke: nativeInvoke, listen: nativeListen,
  fileDrop: () => () => {}, window: {hide: async () => {}, isVisible: async () => true, setZoom: async () => {}}};
beforeEach(() => {
  nativeInvoke.mockReset(); nativeListen.mockReset();
  Object.defineProperty(window, 'researchAssistantDesktop', {value: bridge, configurable: true});
  selectAppRuntime({mode: 'desktop', storage: localStorage, gateways: {}, dispose() {}});
});
afterEach(() => {Reflect.deleteProperty(window, 'researchAssistantDesktop'); selectAppRuntime(previous);});
it('routes the original command and JSON arguments through the isolated bridge', async () => {
  nativeInvoke.mockResolvedValue({command: 'read_note', requestId: 'request-1', ok: true, result: {kind: 'json', json: '{"title":"中文","revision":7}'}});
  await expect(invoke('read_note', {pageId: 'page-1'})).resolves.toEqual({title: '中文', revision: 7});
  expect(nativeInvoke).toHaveBeenCalledExactlyOnceWith('read_note', '{"pageId":"page-1"}');
});
it.each(['"original string error"', '{"code":"storage_error","operationId":"operation-1","message":"safe cause"}'])('retains original declared errors: %s', async json => {
  nativeInvoke.mockResolvedValue({command: 'read_note', requestId: 'request-1', ok: false, error: {kind: 'declared', json}});
  await expect(invoke('read_note')).rejects.toEqual(JSON.parse(json));
});
it('retains runtime diagnostics and request identity', async () => {
  const failure = {code: 'CORE_COMMAND_ARGUMENTS_INVALID', message: 'Invalid command arguments', phase: 'arguments' as const,
    diagnostic: {category: 'data' as const, line: 2, column: 3}};
  nativeInvoke.mockResolvedValue({command: 'read_note', requestId: 'request-1', ok: false, error: {kind: 'runtime', failure}});
  await expect(invoke('read_note')).rejects.toMatchObject({...failure, requestId: 'request-1', command: 'read_note'});
});
it('keeps binary replies as their original ArrayBuffer', async () => {
  const bytes = new Uint8Array([0, 255, 128]).buffer;
  nativeInvoke.mockResolvedValue({command: 'read_note', requestId: 'request-1', ok: true, result: {kind: 'bytes', bytes}});
  await expect(invoke('read_note')).resolves.toBe(bytes);
});
it('rejects a reply for another command', async () => {
  nativeInvoke.mockResolvedValue({command: 'other', requestId: 'request-1', ok: true, result: {kind: 'json', json: 'null'}});
  await expect(invoke('read_note')).rejects.toMatchObject({code: 'DESKTOP_COMMAND_REPLY_INVALID'});
});
it('keeps preview dispatch fail-closed even inside an Electron host', async () => {
  const preview = vi.fn(async () => 'preview');
  selectAppRuntime({mode: 'preview', storage: localStorage, gateways: {}, invoke: preview, dispose() {}});
  await expect(invoke('read_note')).resolves.toBe('preview');
  selectAppRuntime({mode: 'preview', storage: localStorage, gateways: {}, dispose() {}});
  await expect(invoke('read_note')).rejects.toThrow('预览未覆盖平台调用');
  await expect(listen('note-changed', () => {})).rejects.toThrow('预览未覆盖平台事件');
  expect(nativeInvoke).not.toHaveBeenCalled(); expect(nativeListen).not.toHaveBeenCalled();
});
it('preserves the original event payload and releases its subscription', async () => {
  let receive: ((value: DesktopEvent) => void) | undefined;
  const stop = vi.fn(); nativeListen.mockImplementation(async (_name, listener) => {receive = listener; return stop;});
  const received = vi.fn(), unlisten = await listen('note-changed', received);
  receive?.({event: 'note-changed', json: '{"pageId":"page-1"}'});
  expect(received).toHaveBeenCalledWith({event: 'note-changed', id: expect.any(Number), payload: {pageId: 'page-1'}});
  unlisten(); expect(stop).toHaveBeenCalledOnce();
});
