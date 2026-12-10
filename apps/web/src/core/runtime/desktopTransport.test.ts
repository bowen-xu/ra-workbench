/** @vitest-environment happy-dom */
import {afterEach, beforeEach, expect, it, vi} from 'vitest';
import type {DesktopBridge, DesktopEvent} from '../../../../desktop/src/shared/desktop-protocol';
import {getAppRuntime, selectAppRuntime} from './appRuntime';
import {desktopBridge, hasElectronBridge, invokeDesktopExact} from './desktopTransport';
import {invoke} from './platformCore';
import {listen} from './platformEvents';
import {createPluginTransport} from './plugins/pluginTransport';

const previous = getAppRuntime();
const nativeInvoke = vi.fn<DesktopBridge['invoke']>();
const nativeListen = vi.fn<DesktopBridge['listen']>();
const platform: DesktopBridge['platform'] = {
  dialog: {open: vi.fn(async () => null), save: vi.fn(async () => null), confirm: vi.fn(async () => false)},
  clipboard: {readText: vi.fn(async () => 'synthetic paste')},
  paths: {downloads: vi.fn(async () => '/synthetic-downloads'), join: vi.fn(async () => '/synthetic/export')},
  opener: {openWeb: vi.fn(async () => {}), openPath: vi.fn(async () => {}), reveal: vi.fn(async () => {})},
};
const bridge: DesktopBridge = {protocolVersion: 2, invoke: nativeInvoke, listen: nativeListen,
  platform,
  fileDrop: () => () => {}, window: {hide: async () => {}, isVisible: async () => true, setZoom: async () => {}, setTrafficLightGeometry: async () => {}}};
beforeEach(() => {
  nativeInvoke.mockReset(); nativeListen.mockReset();
  Object.defineProperty(window, 'researchAssistantDesktop', {value: bridge, configurable: true});
  selectAppRuntime({mode: 'desktop', storage: localStorage, gateways: {}, dispose() {}});
});
afterEach(() => {Reflect.deleteProperty(window, 'researchAssistantDesktop'); selectAppRuntime(previous); vi.clearAllMocks();});
it('routes the original command and JSON arguments through the isolated bridge', async () => {
  nativeInvoke.mockResolvedValue({command: 'read_note', requestId: 'request-1', ok: true, result: {kind: 'json', json: '{"title":"中文","revision":7}'}});
  await expect(invoke('read_note', {pageId: 'page-1'})).resolves.toEqual({title: '中文', revision: 7});
  expect(nativeInvoke).toHaveBeenCalledExactlyOnceWith('read_note', '{"pageId":"page-1"}');
});
it('fails closed when a preload bridge omits one finite platform operation', () => {
 const malformed = {...bridge, platform: {...platform, opener: {...platform.opener, reveal: undefined}}};
 Object.defineProperty(window, 'researchAssistantDesktop', {value: malformed, configurable: true});
 expect(desktopBridge()).toBeUndefined(); expect(hasElectronBridge()).toBe(false);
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

it('uses exact JSON for an opted-in command and leaves ordinary commands unchanged', async () => {
  nativeInvoke.mockResolvedValueOnce({command: 'request_plugin_operation', requestId: 'r', ok: true,
    result: {kind: 'json', json: '{"large":9007199254740993,"negativeZero":-0.0,"wholeReal":1.0}'}});
  const result = await invokeDesktopExact('request_plugin_operation', {payload: {large: 9007199254740993n, negativeZero: -0, wholeReal: 1}});
  expect(result).toEqual({large: 9007199254740993n, negativeZero: -0, wholeReal: 1});
  const [command, wire] = nativeInvoke.mock.calls[0]!;
  expect(command).toBe('request_plugin_operation');
  expect(wire).toContain('9007199254740993'); expect(wire).toContain('-0.0'); expect(wire).toContain('1.0');
});

it('keeps exact declared errors and rejects invalid values before dispatch', async () => {
  nativeInvoke.mockResolvedValueOnce({command: 'x', requestId: 'r', ok: false,
    error: {kind: 'declared', json: '{"code":"conflict","revision":9007199254740993,"zero":-0.0}'}});
  await expect(invokeDesktopExact('x', {})).rejects.toEqual({code: 'conflict', revision: 9007199254740993n, zero: -0});
  await expect(invokeDesktopExact('x', {bad: Infinity})).rejects.toMatchObject({code: 'plugin_transport_payload_invalid'});
  expect(nativeInvoke).toHaveBeenCalledTimes(1);
});

it('routes exact plugin values through the actual renderer transport and desktop bridge', async () => {
  nativeInvoke.mockResolvedValueOnce({command: 'request_plugin_operation', requestId: 'r', ok: true,
    result: {kind: 'json', json: '{"nested":[9007199254740993,-0.0]}'}});
  const transport = createPluginTransport({pluginId: 'fixture', packageKey: 'a'.repeat(64),
    capabilities: [{id: 'fixture.data', version: 1}], admit() {}, isActive: () => true});
  await expect(transport.requestExact!({capability: 'fixture.data', operation: 'read',
    payload: {nested: [9007199254740993n, -0]}})).resolves.toEqual({nested: [9007199254740993n, -0]});
  const wire = nativeInvoke.mock.calls[0]![1];
  expect(wire).toContain('"valueFormat":"exact-json"'); expect(wire).toContain('9007199254740993'); expect(wire).toContain('-0.0');
  transport.close();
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
it('uses the same platform adapter contracts for dialogs, paths and explicit text paste', async () => {
  const {open, save, confirm} = await import('./platformDialog');
  const {downloadDir, join} = await import('./platformPath');
  const {readClipboardText} = await import('./platformClipboard');
  await expect(open({directory: true, multiple: false})).resolves.toBeNull();
  expect(platform.dialog.open).toHaveBeenCalledWith({directory: true, multiple: false});
  await expect(save({defaultPath: 'export.pdf'})).resolves.toBeNull();
  expect(platform.dialog.save).toHaveBeenCalledWith({defaultPath: 'export.pdf'});
  await expect(confirm('Synthetic confirmation')).resolves.toBe(false);
  expect(platform.dialog.confirm).toHaveBeenCalledWith('Synthetic confirmation');
  await expect(downloadDir()).resolves.toBe('/synthetic-downloads');
  await expect(join('/synthetic', 'export')).resolves.toBe('/synthetic/export');
  expect(platform.paths.join).toHaveBeenCalledWith(['/synthetic', 'export']);
  await expect(readClipboardText()).resolves.toBe('synthetic paste');
});
it('keeps opener destinations and selected applications behind finite operations', async () => {
  const {openBrowserPage} = await import('./browserAdapter');
  const {openPath, revealItemInDir} = await import('./platformOpener');
  await openBrowserPage('https://example.org/论文');
  expect(platform.opener.openWeb).toHaveBeenCalledWith('https://example.org/%E8%AE%BA%E6%96%87');
  await expect(openBrowserPage('file:///synthetic')).rejects.toThrow('BROWSER_INVALID_URL');
  await openPath('/synthetic/file', 'Synthetic Viewer');
  expect(platform.opener.openPath).toHaveBeenCalledWith('/synthetic/file', 'Synthetic Viewer');
  await revealItemInDir('/synthetic/file'); expect(platform.opener.reveal).toHaveBeenCalledWith(['/synthetic/file']);
});
it('retains platform failure identity and sanitizes confirmation feedback', async () => {
  const {save, confirm} = await import('./platformDialog');
  const failure = {code: 'permission_denied', message: 'synthetic private dialog input', requestId: 'request-platform'};
  vi.mocked(platform.dialog.save).mockRejectedValueOnce(failure);
  await expect(save({defaultPath: 'export.json'})).rejects.toMatchObject(failure);
  vi.mocked(platform.dialog.confirm).mockRejectedValueOnce(failure);
  const result = confirm('Synthetic private confirmation');
  await expect(result).rejects.toMatchObject({code: 'PLATFORM_CONFIRMATION_FAILED', diagnostic: {code: 'permission_denied', requestId: 'request-platform'}});
  await expect(result).rejects.toThrow(/electron:dialog-confirm.*request-platform/u);
  await expect(result).rejects.not.toThrow(/private/u);
});
it('keeps browser operation diagnostics while removing URL credentials and query values', async () => {
  const {openBrowserPage} = await import('./browserAdapter');
  vi.mocked(platform.opener.openWeb).mockRejectedValueOnce({code: 'EACCES', requestId: 'request-browser',
    message: 'Cannot open https://synthetic-user:synthetic-password@example.org/source?token=synthetic-token'});
  const pending = openBrowserPage('https://example.org/source');
  await expect(pending).rejects.toMatchObject({code: 'BROWSER_OPEN_FAILED', requestId: 'request-browser', diagnostic: {code: 'EACCES'}});
  await expect(pending).rejects.toThrow(/https:\/\/example.org\/source.*request-browser/u);
  await expect(pending).rejects.not.toThrow(/synthetic-user|synthetic-password|synthetic-token/u);
});
it('keeps preview file operations mocked inside an Electron host', async () => {
  selectAppRuntime({mode: 'preview', storage: localStorage, gateways: {}, dispose() {}});
  const {open, save, confirm} = await import('./platformDialog');
  const {downloadDir} = await import('./platformPath');
  const {openPath, revealItemInDir} = await import('./platformOpener');
  const originalConfirm = Object.getOwnPropertyDescriptor(window, 'confirm');
  Object.defineProperty(window, 'confirm', {value: vi.fn(() => false), configurable: true});
  await expect(open({directory: true})).resolves.toBe('/Users/preview/Documents');
  await expect(save({defaultPath: 'export'})).resolves.toBe('mock://export-result');
  await expect(downloadDir()).resolves.toBe('mock://downloads');
  await expect(confirm('Preview confirmation')).resolves.toBe(false);
  await openPath('/synthetic'); await revealItemInDir('/synthetic');
  expect(platform.dialog.open).not.toHaveBeenCalled(); expect(platform.dialog.save).not.toHaveBeenCalled();
  expect(platform.dialog.confirm).not.toHaveBeenCalled(); expect(platform.paths.downloads).not.toHaveBeenCalled();
  expect(platform.opener.openPath).not.toHaveBeenCalled(); expect(platform.opener.reveal).not.toHaveBeenCalled();
  if (originalConfirm) Object.defineProperty(window, 'confirm', originalConfirm); else Reflect.deleteProperty(window, 'confirm');
});
