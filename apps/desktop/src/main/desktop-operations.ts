import {app, BrowserWindow, clipboard, dialog, ipcMain, shell, type IpcMainInvokeEvent, type OpenDialogOptions, type SaveDialogOptions} from 'electron';
import {randomUUID} from 'node:crypto';
import {execFile} from 'node:child_process';
import {copyFile, mkdtemp, rm, stat, writeFile} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';
import type {DesktopDialogOptions, DesktopOpenOptions, DesktopOperationReply} from '../shared/desktop-protocol.js';
import {DESKTOP_PLATFORM_CHANNELS, DESKTOP_WEB_PROTOCOLS} from '../shared/desktop-protocol.js';
import {joinPlatformPaths} from './platform-path.js';

const channels = DESKTOP_PLATFORM_CHANNELS;
function invalid(): never {throw new Error('DESKTOP_PLATFORM_ARGUMENTS_INVALID');}
function text(value: unknown): string {if (typeof value !== 'string' || value.includes('\0')) invalid(); return value;}
function strings(value: unknown): string[] {if (!Array.isArray(value)) invalid(); return value.map(text);}
function count(args: readonly unknown[], min: number, max = min): void {if (args.length < min || args.length > max) invalid();}
function options(value: unknown, opening: boolean): DesktopOpenOptions {
  if (value === undefined) return {};
  if (value === null || typeof value !== 'object' || Array.isArray(value)) invalid();
  const row = value as Record<string, unknown>, result: Record<string, unknown> = {};
  const allowed = opening ? ['title', 'defaultPath', 'filters', 'canCreateDirectories', 'multiple', 'directory', 'recursive', 'pickerMode', 'fileAccessMode']
    : ['title', 'defaultPath', 'filters', 'canCreateDirectories'];
  for (const key of Object.keys(row)) {
    if (!allowed.includes(key)) invalid();
    const item = row[key]; if (item === undefined) continue;
    if (['title', 'defaultPath', 'pickerMode', 'fileAccessMode'].includes(key)) result[key] = text(item);
    else if (key === 'filters') {
      if (!Array.isArray(item)) invalid();
      result[key] = item.map((filter: unknown) => {
        if (filter === null || typeof filter !== 'object' || !('name' in filter) || !('extensions' in filter)) invalid();
        return {name: text(filter.name), extensions: strings(filter.extensions)};
      });
    } else {if (typeof item !== 'boolean') invalid(); result[key] = item;}
  }
  return result as DesktopOpenOptions;
}
function dialogOptions(value: DesktopDialogOptions): Pick<OpenDialogOptions, 'title' | 'defaultPath' | 'filters'> {
  return {...(value.title === undefined ? {} : {title: value.title}), ...(value.defaultPath === undefined ? {} : {defaultPath: value.defaultPath}),
    ...(value.filters === undefined ? {} : {filters: value.filters.map(filter => ({name: filter.name, extensions: [...filter.extensions]}))})};
}

const CJK_GLYPH_RE = /[\u4e00-\u9fff\u3400-\u4dbf\uf900-\ufaff]/u;

async function isFile(filePath: string): Promise<boolean> {
  try {
    return (await stat(filePath)).isFile();
  } catch {
    return false;
  }
}

async function resolveNotePdfFontsDir(options_?: {
  readonly rendererRoot?: string;
  readonly applicationRoot?: string;
}): Promise<string | null> {
  const moduleDir = path.dirname(fileURLToPath(import.meta.url));
  const candidates = [
    options_?.rendererRoot ? path.join(options_.rendererRoot, 'resources', 'note-pdf-fonts') : null,
    options_?.applicationRoot ? path.join(options_.applicationRoot, 'renderer', 'resources', 'note-pdf-fonts') : null,
    options_?.applicationRoot ? path.join(options_.applicationRoot, 'apps', 'web', 'public', 'resources', 'note-pdf-fonts') : null,
    path.resolve(moduleDir, '../../../../apps/web/public/resources/note-pdf-fonts'),
    path.resolve(moduleDir, '../../../../../apps/web/public/resources/note-pdf-fonts'),
  ];
  for (const candidate of candidates) {
    if (!candidate) continue;
    if (await isFile(path.join(candidate, 'ResearchAssistantSans-Regular.ttf'))) {
      return candidate;
    }
  }
  return null;
}

async function stageCjkPdfFontCss(
  tmpDir: string,
  svg: string,
  options_?: {readonly rendererRoot?: string; readonly applicationRoot?: string},
): Promise<string> {
  if (!CJK_GLYPH_RE.test(svg)) return '';
  const sourceDir = await resolveNotePdfFontsDir(options_);
  if (sourceDir === null) return '';

  const faces: {readonly file: string; readonly weight: number}[] = [
    {file: 'ResearchAssistantSans-Regular.ttf', weight: 400},
    {file: 'ResearchAssistantSans-Bold.ttf', weight: 700},
  ];
  const rules: string[] = [];
  for (const face of faces) {
    const sourcePath = path.join(sourceDir, face.file);
    if (!(await isFile(sourcePath))) continue;
    await copyFile(sourcePath, path.join(tmpDir, face.file));
    for (const family of ['ResearchAssistantSans', 'Noto Sans SC']) {
      rules.push(
        `@font-face{font-family:'${family}';src:url('./${face.file}') format('truetype');font-weight:${face.weight};font-style:normal;font-display:swap;}`,
      );
    }
  }
  return rules.join('');
}

/** Main owns OS effects. No channel selector, shell text or Node object is
 * exposed to Web; every operation shares the registered frame's authority. */
export class ElectronDesktopOperations {
  constructor(
    window: BrowserWindow,
    authorize: (event: IpcMainInvokeEvent) => number,
    options_?: {
      readonly onRelaunch?: () => Promise<void> | void;
      readonly rendererRoot?: string;
      readonly applicationRoot?: string;
    },
  ) {
    const register = (channel: typeof channels[number], operation: (args: unknown[]) => unknown | Promise<unknown>) => {
      ipcMain.handle(channel, async (event, ...args: unknown[]): Promise<DesktopOperationReply<unknown>> => {
        const generation = authorize(event);
        try {
          const value: unknown = await operation(args);
          if (generation !== authorize(event)) throw new Error('DESKTOP_FRAME_REPLACED');
          return {ok: true, value};
        } catch (cause) {
          const source = cause instanceof Error ? cause : undefined;
          const code = source && 'code' in source && typeof source.code === 'string' ? source.code
            : source && /^[A-Z][A-Z0-9_]+$/u.test(source.message) ? source.message : 'DESKTOP_PLATFORM_OPERATION_FAILED';
          return {ok: false, error: {code, message: source?.message ?? code, requestId: randomUUID()}};
        }
      });
    };
    register('desktop:dialog-open', async args => {
      count(args, 0, 1); const value = options(args[0], true);
      const properties: NonNullable<OpenDialogOptions['properties']> = [value.directory ? 'openDirectory' : 'openFile'];
      if (value.multiple) properties.push('multiSelections');
      if (value.canCreateDirectories !== false) properties.push('createDirectory');
      const result = await dialog.showOpenDialog(window, {...dialogOptions(value), properties});
      return result.canceled ? null : value.multiple ? result.filePaths : result.filePaths[0] ?? null;
    });
    register('desktop:dialog-save', async args => {
      count(args, 0, 1); const value = options(args[0], false);
      const properties: NonNullable<SaveDialogOptions['properties']> = ['showOverwriteConfirmation'];
      if (value.canCreateDirectories !== false) properties.push('createDirectory');
      const result = await dialog.showSaveDialog(window, {...dialogOptions(value), properties});
      return result.canceled ? null : result.filePath || null;
    });
    register('desktop:dialog-confirm', async args => {
      count(args, 1); const message = text(args[0]);
      const result = await dialog.showMessageBox(window, {type: 'info', title: app.name, message, buttons: ['OK', 'Cancel'], defaultId: 0, cancelId: 1, noLink: true});
      return result.response === 0;
    });
    register('desktop:clipboard-text', args => {count(args, 0); return clipboard.readText();});
    register('desktop:downloads', args => {count(args, 0); return app.getPath('downloads');});
    register('desktop:path-join', args => {count(args, 1); return joinPlatformPaths(strings(args[0]));});
    register('desktop:open-web', async args => {
      count(args, 1); let url: URL; try {url = new URL(text(args[0]));} catch {throw new Error('BROWSER_INVALID_URL');}
      if (!(DESKTOP_WEB_PROTOCOLS as readonly string[]).includes(url.protocol)) throw new Error('BROWSER_INVALID_URL');
      await shell.openExternal(url.href);
    });
    register('desktop:open-path', async args => {
      count(args, 1, 2); const file = text(args[0]), application = args[1] === undefined ? undefined : text(args[1]);
      if (application !== undefined) {
        // Preserve the original explicitly selected application without shell
        // interpolation. Ordinary opens continue through Electron's OS owner.
        if (process.platform === 'darwin') await promisify(execFile)('/usr/bin/open', ['-a', application, '--', file]);
        else await promisify(execFile)(application, [file]);
      } else {
        const error = await shell.openPath(file);
        if (error) throw Object.assign(new Error(error), {code: 'DESKTOP_PATH_OPEN_FAILED'});
      }
    });
    register('desktop:reveal', args => {count(args, 1); const files = strings(args[0]); for (const file of files) shell.showItemInFolder(file);});
    register('desktop:relaunch', args => {
      count(args, 0);
      setImmediate(() => {
        if (options_?.onRelaunch) {
          void Promise.resolve(options_.onRelaunch()).catch(cause => {
            console.error(cause instanceof Error ? cause.message : 'DESKTOP_RELOAD_RUNTIME_FAILED');
          });
          return;
        }
        app.relaunch();
        app.exit(0);
      });
    });
    register('desktop:export-svg-pdf', async args => {
      count(args, 1);
      const raw = args[0];
      if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) invalid();
      const input = raw as Record<string, unknown>;
      const svg = text(input.svg);
      if (svg.length === 0 || Buffer.byteLength(svg, 'utf8') > 16 * 1024 * 1024) invalid();
      const widthPx = typeof input.widthPx === 'number' && Number.isFinite(input.widthPx) ? Math.ceil(input.widthPx) : NaN;
      const heightPx = typeof input.heightPx === 'number' && Number.isFinite(input.heightPx) ? Math.ceil(input.heightPx) : NaN;
      if (!(widthPx >= 16 && widthPx <= 16000 && heightPx >= 16 && heightPx <= 16000)) invalid();
      const bg = input.background === undefined ? '#ffffff' : text(input.background);
      if (!/^(?:#[0-9a-fA-F]{3,8}|transparent|rgba?\([0-9.,\s%]+\))$/u.test(bg.trim())) invalid();

      let tmpDir: string | undefined;
      let offscreen: BrowserWindow | undefined;
      try {
        tmpDir = await mkdtemp(path.join(os.tmpdir(), 'ra-svg-pdf-'));
        offscreen = new BrowserWindow({
          show: false,
          width: Math.min(widthPx, 4096),
          height: Math.min(heightPx, 4096),
          webPreferences: {
            sandbox: true,
            contextIsolation: true,
            javascript: false,
          },
        });
        const cjkFontCss = await stageCjkPdfFontCss(tmpDir, svg, options_);
        const html = `<!doctype html><html><head><meta charset="utf-8"><style>${cjkFontCss}@page{size:${widthPx}px ${heightPx}px;margin:0;}html,body{margin:0;padding:0;width:${widthPx}px;height:${heightPx}px;overflow:hidden;background:${bg.trim()};}svg{display:block;width:${widthPx}px;height:${heightPx}px;}</style></head><body>${svg}</body></html>`;
        const htmlPath = path.join(tmpDir, 'export.html');
        await writeFile(htmlPath, html, 'utf8');
        await offscreen.loadFile(htmlPath);
        const buffer = await offscreen.webContents.printToPDF({
          printBackground: true,
          preferCSSPageSize: true,
          margins: {top: 0, bottom: 0, left: 0, right: 0},
        });
        return new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength);
      } finally {
        if (offscreen && !offscreen.isDestroyed()) offscreen.destroy();
        if (tmpDir) await rm(tmpDir, {recursive: true, force: true}).catch(() => undefined);
      }
    });
  }
  dispose(): void {for (const channel of channels) ipcMain.removeHandler(channel);}
}
