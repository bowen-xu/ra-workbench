// Original core/runtime_plugins/files.rs, Workbench c54f796.
import path from 'node:path';
import {createHash} from 'node:crypto';
import {lstat, realpath, stat} from 'node:fs/promises';
import {Directory, type NativeFile} from '../agent/instructions/directory.mts';
import {InstructionReadError} from '../agent/instructions.mts';
import {RuntimePluginError} from './index.mts';
export const MAX_RESOURCE_BYTES = 64 * 1024 * 1024;
export function relativePath(value: string): void {
  if (value === '' || value.startsWith('/') || /[\x00-\x1f\x7f:\\%?#]/u.test(value) || value.split('/').some(segment => segment === '' || segment === '.' || segment === '..')) throw RuntimePluginError.new('runtime_plugin_path_invalid', '插件资源必须使用未编码的规范相对POSIX路径。');
}
export async function controlledRoot(root: string): Promise<string> {
  if (!path.isAbsolute(root) || root.split(path.sep).some(part => part === '..')) throw RuntimePluginError.new('runtime_plugin_root_invalid', '插件包目录必须是显式配置的绝对目录。');
  let real: string; try {real = await realpath(root);} catch (cause) {throw io('目录定位', cause);}
  if (!(await stat(real)).isDirectory()) throw RuntimePluginError.new('runtime_plugin_root_invalid', '配置的插件包位置不是目录。'); return real;
}
function below(real: string, root: string): boolean {const relative = path.relative(root, real); return relative !== '' && relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative);}
export async function directory(directory: string, root: string): Promise<string> {
  let metadata; try {metadata = await lstat(directory);} catch (cause) {throw io('包目录读取', cause);}
  if (metadata.isSymbolicLink() || !metadata.isDirectory()) throw unsupported();
  let real: string; try {real = await realpath(directory);} catch (cause) {throw io('包目录定位', cause);}
  if (!below(real, root)) throw unsupported(); return real;
}
export async function checkedFile(directory: string, realDirectory: string, relative: string): Promise<string> {
  relativePath(relative); let current = directory; const parts = relative.split('/');
  for (const [index, segment] of parts.entries()) {
    current = path.join(current, segment); let metadata; try {metadata = await lstat(current);} catch (cause) {throw io('资源状态读取', cause).resource(relative);}
    if (metadata.isSymbolicLink() || (index + 1 === parts.length ? !metadata.isFile() : !metadata.isDirectory())) throw unsupported().resource(relative);
  }
  let real: string; try {real = await realpath(current);} catch (cause) {throw io('资源定位', cause).resource(relative);}
  if (!below(real, realDirectory)) throw unsupported().resource(relative); return real;
}
export async function openFile(realDirectory: string, relative: string): Promise<NativeFile> {
  relativePath(relative);
  function map(cause: unknown): RuntimePluginError {
    if (cause instanceof InstructionReadError && cause.kind === 'InvalidScope') return unsupported().resource(relative);
    if (cause instanceof InstructionReadError && cause.kind === 'UnsupportedPlatform') return RuntimePluginError.new('runtime_plugin_platform_unsupported', '此平台尚未提供插件包资源所需的原子受控目录读取。');
    return RuntimePluginError.new('runtime_plugin_filesystem_unavailable', `插件包受控资源打开失败：${String(cause)}`).resource(relative);
  }
  let directory: Directory; try {directory = await Directory.root(realDirectory);} catch (cause) {throw map(cause);}
  try {
    const parts = relative.split('/');
    for (const part of parts.slice(0, -1)) {let child: Directory; try {child = await directory.child(part);} catch (cause) {throw map(cause);} await directory.close(); directory = child;}
    const leaf = parts.at(-1); if (leaf === undefined) throw unsupported().resource(relative);
    let file: NativeFile | null; try {file = await directory.file(leaf);} catch (cause) {throw map(cause);}
    if (file === null) throw RuntimePluginError.new('runtime_plugin_resource_missing', '插件构建资源不存在或不是常规文件。').resource(relative); return file;
  } finally {await directory.close();}
}
export async function read(directory: string, realDirectory: string, relative: string): Promise<readonly [string, Uint8Array]> {
  const real = await checkedFile(directory, realDirectory, relative), file = await openFile(realDirectory, relative); const chunks: Buffer[] = []; let length = 0;
  try {
    while (length < MAX_RESOURCE_BYTES + 1) {
      const buffer = Buffer.allocUnsafe(Math.min(256 * 1024, MAX_RESOURCE_BYTES + 1 - length)); let bytesRead: number;
      try {({bytesRead} = await file.read(buffer, 0, buffer.length, null));} catch (cause) {throw io('资源读取', cause).resource(relative);}
      if (bytesRead === 0) break; chunks.push(buffer.subarray(0, bytesRead)); length += bytesRead;
    }
  } finally {await file.close();}
  if (length > MAX_RESOURCE_BYTES) throw RuntimePluginError.new('runtime_plugin_resource_limit', '单个插件构建资源超过64 MiB限制。').resource(relative);
  if (await checkedFile(directory, realDirectory, relative) !== real) throw changed(relative); return [real, Buffer.concat(chunks, length)];
}
export function digest(bytes: Uint8Array): string {return createHash('sha256').update(bytes).digest('hex');}
export function changed(relative: string): RuntimePluginError {return RuntimePluginError.new('runtime_plugin_resource_changed', '插件包资源已改变，请重新发现并核对包后再加载。').resource(relative);}
export function unsupported(): RuntimePluginError {return RuntimePluginError.new('runtime_plugin_resource_unsupported', '插件包仅支持受控目录内的常规文件和目录，不支持符号链接或特殊文件。');}
export function io(operation: string, cause: unknown): RuntimePluginError {
  const code = typeof cause === 'object' && cause !== null && 'code' in cause ? cause.code : undefined;
  return RuntimePluginError.new(code === 'ENOENT' ? 'runtime_plugin_resource_missing' : code === 'EACCES' || code === 'EPERM' ? 'runtime_plugin_resource_forbidden' : 'runtime_plugin_filesystem_unavailable', `插件包${operation}失败：${String(cause)}`);
}
export function mimeType(relative: string): string {
  const extension = relative.split('.').at(-1) ?? '';
  const types: Readonly<Record<string, string>> = {js: 'text/javascript; charset=utf-8', mjs: 'text/javascript; charset=utf-8', cjs: 'text/javascript; charset=utf-8', css: 'text/css; charset=utf-8',
    json: 'application/json; charset=utf-8', map: 'application/json; charset=utf-8', html: 'text/html; charset=utf-8', txt: 'text/plain; charset=utf-8', svg: 'image/svg+xml', png: 'image/png',
    jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', avif: 'image/avif', woff: 'font/woff', woff2: 'font/woff2', ttf: 'font/ttf', otf: 'font/otf', wasm: 'application/wasm'};
  return types[extension] ?? 'application/octet-stream';
}
