// @vitest-environment happy-dom
import {afterEach, expect, it, vi} from 'vitest';
import {access, readdir, readFile} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type {BrowserWindow, IpcMainInvokeEvent} from 'electron';
import {ElectronDesktopOperations} from '../src/main/desktop-operations.js';
import {buildMacRelaunchShellArgs} from '../src/main/electron-updater.js';
import {currentApplicationBundle} from '../src/main/updater-adapter.js';

const effects = vi.hoisted(() => ({handle: vi.fn(), removeHandler: vi.fn(), open: vi.fn(), save: vi.fn(), confirm: vi.fn(),
  clipboard: vi.fn(), getPath: vi.fn(() => '/synthetic-downloads'), openWeb: vi.fn(), openPath: vi.fn(), reveal: vi.fn(),
  execFile: vi.fn((_file, _args, callback) => callback(null, '', '')),
  offscreenLoadFile: vi.fn(), offscreenLoadUrl: vi.fn(), offscreenPrintToPdf: vi.fn(), offscreenDestroy: vi.fn(),
  throwOnWindowCreate: false}));
vi.mock('electron', () => {
  class MockBrowserWindow {
    webContents = {printToPDF: effects.offscreenPrintToPdf};
    loadFile = effects.offscreenLoadFile;
    loadURL = effects.offscreenLoadUrl;
    isDestroyed = () => false;
    destroy = effects.offscreenDestroy;
    constructor() {
      if (effects.throwOnWindowCreate) throw new Error('MOCK_BROWSER_WINDOW_FAILED');
    }
  }
  return {app: {name: 'Research Assistant Dev', getPath: effects.getPath},
    BrowserWindow: MockBrowserWindow,
    ipcMain: {handle: effects.handle, removeHandler: effects.removeHandler}, clipboard: {readText: effects.clipboard},
    dialog: {showOpenDialog: effects.open, showSaveDialog: effects.save, showMessageBox: effects.confirm},
    shell: {openExternal: effects.openWeb, openPath: effects.openPath, showItemInFolder: effects.reveal}};
});
vi.mock('node:child_process', () => ({execFile: effects.execFile, default: {execFile: effects.execFile}}));
let owner: ElectronDesktopOperations | undefined;
afterEach(() => {owner?.dispose(); owner = undefined; vi.clearAllMocks();});
function fixture() {
  const window = {} as BrowserWindow, event = {} as IpcMainInvokeEvent;
  let generation = 0, authorized = true;
  owner = new ElectronDesktopOperations(window, () => {if (!authorized) throw new Error('DESKTOP_IPC_DENIED'); return generation;});
  const call = (channel: string, ...args: unknown[]): Promise<unknown> => {
    const handler: unknown = effects.handle.mock.calls.find(call => call[0] === channel)?.[1];
    if (typeof handler !== 'function') throw new Error('handler missing'); return handler(event, ...args) as Promise<unknown>;
  };
  return {window, call, navigate() {generation++;}, deny() {authorized = false;}};
}
it('preserves open directory, multi-selection, filters and cancellation contracts', async () => {
  const {window, call} = fixture(); effects.open.mockResolvedValue({canceled: false, filePaths: ['/one', '/two']});
  const options = {title: 'Synthetic selection', directory: true, multiple: true, defaultPath: '/synthetic', canCreateDirectories: false,
    filters: [{name: 'PDF', extensions: ['pdf']}]};
  await expect(call('desktop:dialog-open', options)).resolves.toEqual({ok: true, value: ['/one', '/two']});
  expect(effects.open).toHaveBeenCalledWith(window, {title: options.title, defaultPath: '/synthetic', filters: options.filters, properties: ['openDirectory', 'multiSelections']});
  await expect(call('desktop:dialog-open', {})).resolves.toEqual({ok: true, value: '/one'});
  effects.open.mockResolvedValue({canceled: true, filePaths: []});
  await expect(call('desktop:dialog-open', {multiple: true})).resolves.toEqual({ok: true, value: null});
});
it('preserves save cancellation and lets the native owner confirm overwriting', async () => {
  const {window, call} = fixture(); effects.save.mockResolvedValue({canceled: false, filePath: '/synthetic/export.json'});
  await expect(call('desktop:dialog-save', {defaultPath: 'export.json'})).resolves.toEqual({ok: true, value: '/synthetic/export.json'});
  expect(effects.save).toHaveBeenCalledWith(window, {defaultPath: 'export.json', properties: ['showOverwriteConfirmation', 'createDirectory']});
  effects.save.mockResolvedValue({canceled: true, filePath: ''});
  await expect(call('desktop:dialog-save')).resolves.toEqual({ok: true, value: null});
});
it('awaits the actual OK/Cancel response and never admits a canceled confirmation', async () => {
  const {call} = fixture(); let settle: ((value: {response: number}) => void) | undefined;
  effects.confirm.mockReturnValue(new Promise(resolve => {settle = resolve;}));
  let admitted = false; const pending = call('desktop:dialog-confirm', 'Synthetic confirmation').then(value => {admitted = true; return value;});
  await Promise.resolve(); expect(admitted).toBe(false); settle?.({response: 1});
  await expect(pending).resolves.toEqual({ok: true, value: false});
  expect(effects.confirm.mock.calls[0]?.[1]).toMatchObject({buttons: ['OK', 'Cancel'], defaultId: 0, cancelId: 1});
  effects.confirm.mockResolvedValue({response: 0});
  await expect(call('desktop:dialog-confirm', 'Synthetic confirmation')).resolves.toEqual({ok: true, value: true});
});
it('validates arguments before OS effects and denies unregistered frames', async () => {
  const {call, deny} = fixture();
  await expect(call('desktop:dialog-open', {multiple: 'yes'})).resolves.toMatchObject({ok: false, error: {code: 'DESKTOP_PLATFORM_ARGUMENTS_INVALID'}});
  await expect(call('desktop:clipboard-text', 'unexpected')).resolves.toMatchObject({ok: false});
  await expect(call('desktop:reveal', ['/valid', null])).resolves.toMatchObject({ok: false});
  deny(); await expect(call('desktop:dialog-confirm', 'Synthetic')).rejects.toThrow('DESKTOP_IPC_DENIED');
  expect(effects.open).not.toHaveBeenCalled(); expect(effects.confirm).not.toHaveBeenCalled();
  expect(effects.clipboard).not.toHaveBeenCalled(); expect(effects.reveal).not.toHaveBeenCalled();
});
it('reads only plain text on explicit invocation and joins physical paths in main', async () => {
  const {call} = fixture(); expect(effects.clipboard).not.toHaveBeenCalled();
  effects.clipboard.mockResolvedValue('synthetic paste');
  await expect(call('desktop:clipboard-text')).resolves.toEqual({ok: true, value: 'synthetic paste'});
  expect(effects.clipboard).toHaveBeenCalledOnce();
  await expect(call('desktop:downloads')).resolves.toEqual({ok: true, value: '/synthetic-downloads'});
  await expect(call('desktop:path-join', ['/synthetic-downloads', 'folder', '..', 'export.pdf'])).resolves.toEqual({ok: true, value: '/synthetic-downloads/export.pdf'});
});
it('permits HTTP/HTTPS only and does not report shell open failures as success', async () => {
  const {call} = fixture(); effects.openWeb.mockResolvedValue(undefined);
  for (const url of ['file:///tmp/x', 'javascript:alert(1)', 'mailto:someone@example.org', 'invalid']) {
    await expect(call('desktop:open-web', url)).resolves.toMatchObject({ok: false, error: {code: 'BROWSER_INVALID_URL'}});
  }
  expect(effects.openWeb).not.toHaveBeenCalled();
  await call('desktop:open-web', 'https://example.org/论文');
  expect(effects.openWeb).toHaveBeenCalledExactlyOnceWith('https://example.org/%E8%AE%BA%E6%96%87');
  effects.openPath.mockResolvedValue('synthetic OS open failure');
  await expect(call('desktop:open-path', '/synthetic')).resolves.toMatchObject({ok: false, error: {code: 'DESKTOP_PATH_OPEN_FAILED', message: 'synthetic OS open failure', requestId: expect.any(String)}});
});
it.each([
  [[], '.'], [[''], '.'], [['', ''], '.'], [['a'], 'a'], [['', 'a'], 'a'], [['a', 'b'], 'a/b'],
  [['a', '', 'b'], 'a/b'], [['a', '/b', 'c'], 'a/b/c'], [['a', 'b/c', 'd'], 'a/b/c/d'], [['a/', 'b'], 'a/b'],
  [['a', '../..', 'b/'], 'b'], [['a/'], 'a'], [['..'], '.'], [['/'], '/'],
] as const)('preserves the original lexical join contract for %j', async (parts, expected) => {
  const {call} = fixture();
  await expect(call('desktop:path-join', parts)).resolves.toEqual({ok: true, value: process.platform === 'win32' ? expected.replaceAll('/', '\\') : expected});
});
it('keeps explicit application arguments out of shell interpolation', async () => {
  const {call} = fixture(); const file = '/synthetic/a $(literal).pdf', application = 'Synthetic Viewer';
  await expect(call('desktop:open-path', file, application)).resolves.toEqual({ok: true, value: undefined});
  expect(effects.execFile.mock.calls[0]?.slice(0, 2)).toEqual(process.platform === 'darwin' ? ['/usr/bin/open', ['-a', application, '--', file]] : [application, [file]]);
});
it('withholds an old document dialog result after navigation', async () => {
  const {call, navigate} = fixture(); let settle: ((value: {canceled: boolean; filePaths: string[]}) => void) | undefined;
  effects.open.mockReturnValue(new Promise(resolve => {settle = resolve;}));
  const pending = call('desktop:dialog-open'); navigate(); settle?.({canceled: false, filePaths: ['/synthetic-old-document']});
  await expect(pending).resolves.toMatchObject({ok: false, error: {code: 'DESKTOP_FRAME_REPLACED'}});
});
it('builds safe macOS relaunch arguments for replaced .app bundles', () => {
  const bundle = currentApplicationBundle('/Applications/Research Assistant.app/Contents/MacOS/Research Assistant');
  expect(bundle).toBe('/Applications/Research Assistant.app');
  const args = buildMacRelaunchShellArgs(4242, bundle);
  expect(args[0]).toBe('-c');
  expect(args[1]).toContain('open "$2"');
  expect(args.slice(2)).toEqual(['--', '4242', '/Applications/Research Assistant.app']);
});

it('exports SVG to PDF via temp HTML loadFile, stages CJK fonts locally when needed, and cleans up temp dir', async () => {
  const {call} = fixture();
  let observedHtml = '';
  let observedHtmlPath = '';
  let cjkFontCopied = false;
  effects.offscreenLoadFile.mockImplementation(async (htmlPath: string) => {
    observedHtmlPath = htmlPath;
    observedHtml = await readFile(htmlPath, 'utf8');
    try {
      await access(path.join(path.dirname(htmlPath), 'ResearchAssistantSans-Regular.ttf'));
      cjkFontCopied = true;
    } catch {
      cjkFontCopied = false;
    }
  });
  effects.offscreenPrintToPdf.mockResolvedValue(Buffer.from('%PDF-1.4\n%%EOF'));

  const cjkSvg = '<svg xmlns="http://www.w3.org/2000/svg" width="320" height="120"><text x="10" y="40" font-family="ResearchAssistantSans">中文测试</text></svg>';
  const reply = await call('desktop:export-svg-pdf', {svg: cjkSvg, widthPx: 320, heightPx: 120, background: '#ffffff'}) as {ok: boolean; value?: Uint8Array};

  expect(reply.ok).toBe(true);
  expect(new TextDecoder().decode(reply.value)).toContain('%PDF-1.4');
  expect(effects.offscreenLoadUrl).not.toHaveBeenCalled();
  expect(effects.offscreenLoadFile).toHaveBeenCalledOnce();
  expect(path.basename(observedHtmlPath)).toBe('export.html');
  expect(cjkFontCopied).toBe(true);
  expect(observedHtml).toContain("url('./ResearchAssistantSans-Regular.ttf')");
  expect(observedHtml).toContain('中文测试');
  expect(effects.offscreenDestroy).toHaveBeenCalledOnce();
  await expect(access(path.dirname(observedHtmlPath))).rejects.toThrow();
});

it('cleans up mkdtemp directory even when offscreen BrowserWindow construction fails', async () => {
  const {call} = fixture();
  const before = new Set((await readdir(os.tmpdir())).filter(name => name.startsWith('ra-svg-pdf-')));
  effects.throwOnWindowCreate = true;
  try {
    const reply = await call('desktop:export-svg-pdf', {svg: '<svg/>', widthPx: 100, heightPx: 100}) as {ok: boolean};
    expect(reply.ok).toBe(false);
  } finally {
    effects.throwOnWindowCreate = false;
  }
  const after = (await readdir(os.tmpdir())).filter(name => name.startsWith('ra-svg-pdf-'));
  expect(after.filter(name => !before.has(name))).toEqual([]);
});
