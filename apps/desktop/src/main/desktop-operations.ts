import {app, clipboard, dialog, ipcMain, shell, type BrowserWindow, type IpcMainInvokeEvent, type OpenDialogOptions, type SaveDialogOptions} from 'electron';
import {randomUUID} from 'node:crypto';
import {execFile} from 'node:child_process';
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
/** Main owns OS effects. No channel selector, shell text or Node object is
 * exposed to Web; every operation shares the registered frame's authority. */
export class ElectronDesktopOperations {
  constructor(
    window: BrowserWindow,
    authorize: (event: IpcMainInvokeEvent) => number,
    options_?: {readonly onRelaunch?: () => Promise<void> | void},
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
  }
  dispose(): void {for (const channel of channels) ipcMain.removeHandler(channel);}
}
