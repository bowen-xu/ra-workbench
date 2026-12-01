// Original core/runtime_plugins/management/install.rs, Workbench c54f796.
import {mkdir, mkdtemp, open, readdir, stat, rm} from 'node:fs/promises';
import {join, dirname, basename, extname} from 'node:path';
import * as yauzl from 'yauzl';
import type {Readable} from 'node:stream';
import type {RuntimePluginPackage, PackageSnapshot} from '../index.mts';
import * as files from '../files.mts';
import * as scan from '../scan.mts';
import * as store from './store.mts';
export class StagedPackage implements AsyncDisposable {
  constructor(readonly temporary: string, readonly package_: RuntimePluginPackage, readonly snapshot: PackageSnapshot) {}
  [Symbol.asyncDispose](): Promise<void> {return rm(this.temporary, {recursive: true, force: true});}
}
async function isFile(path: string): Promise<boolean> {try {return (await stat(path)).isFile();} catch {return false;}}
export async function stage(source: string, root: string): Promise<StagedPackage> {
  const parent = dirname(source); if (parent === source) throw files.unsupported();
  const sourceRoot = await files.controlledRoot(parent), staging = await store.directory(join(root, 'staging'));
  let temporary: string; try {temporary = await mkdtemp(join(staging, 'package-'));} catch (cause) {throw files.io('插件暂存目录创建', cause);}
  try {
    const output = join(temporary, 'package'); try {await mkdir(output);} catch (cause) {throw files.io('插件目录创建', cause);}
    const extension = extname(source).replace(/[A-Z]/gu, char => char.toLowerCase());
    if (extension === '.zip' || extension === '.rax') await unpack((await files.read(parent, sourceRoot, basename(source)))[1], output);
    else {
      const directory = basename(source) === 'manifest.json' ? parent : source, controlled = await files.controlledRoot(dirname(directory));
      const [, snapshot] = await scan.readPackage(directory, controlled);
      for (const [relative, original] of snapshot.files) {
        const [, bytes] = await files.read(directory, snapshot.realDirectory, relative);
        if (files.digest(bytes) !== original.sha256) throw files.changed(relative);
        await write(output, relative, bytes);
      }
    }
    const controlled = await files.controlledRoot(temporary); let packageDirectory = output;
    if (!await isFile(join(output, 'manifest.json'))) {
      let entries: string[]; try {entries = await readdir(output);} catch (cause) {throw files.io('ZIP包根目录读取', cause);}
      if (entries.length === 0) throw store.error('runtime_plugin_entry_missing', '插件包缺少 manifest.json。');
      if (entries.length !== 1 || !await isFile(join(output, entries[0]!, 'manifest.json'))) throw store.error('runtime_plugin_entry_missing', 'ZIP根目录或唯一顶层包目录须包含 manifest.json。');
      packageDirectory = join(output, entries[0]!);
    }
    const [package_, snapshot] = await scan.readPackage(packageDirectory, controlled); identity(package_);
    return new StagedPackage(temporary, package_, snapshot);
  } catch (cause) {await rm(temporary, {recursive: true, force: true}); throw cause;}
}
export function identity(package_: RuntimePluginPackage): string {
  const manifest = package_.manifest as Record<string, unknown>, id = manifest?.id;
  if (typeof id !== 'string' || !store.validId(id)) throw store.error('plugin_manifest_invalid', '插件 ID 无效。');
  const version = typeof manifest.version === 'string' ? manifest.version : '';
  if (Buffer.byteLength(version) > 128 || !/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/u.test(version)) throw store.error('plugin_manifest_invalid', '插件版本号无效。');
  if (!nativeSupported(manifest)) throw store.error('plugin_native_platform_incompatible', NATIVE_INCOMPATIBLE);
  return id;
}
export const NATIVE_INCOMPATIBLE = '插件原生包的平台或架构与当前应用不兼容。';
/** A package without a native entry runs on every platform. */
export function nativeSupported(manifest: Readonly<Record<string, unknown>>): boolean {
  if (!Object.hasOwn(manifest, 'native')) return true;
  const native = manifest.native as Record<string, unknown> | null;
  const os = process.platform === 'darwin' ? 'macos' : process.platform === 'win32' ? 'windows' : process.platform;
  const arch = process.arch === 'arm64' ? 'aarch64' : process.arch === 'x64' ? 'x86_64' : process.arch;
  return native?.os === os && native?.arch === arch;
}
async function write(root: string, relative: string, bytes: Uint8Array): Promise<void> {
  files.relativePath(relative); const path = join(root, relative);
  try {await mkdir(dirname(path), {recursive: true});} catch (cause) {throw files.io('插件子目录创建', cause);}
  let file; try {file = await open(path, 'wx');} catch (cause) {throw files.io('插件资源暂存', cause);}
  try {await file.writeFile(bytes); await file.sync();} catch (cause) {throw files.io('插件资源落盘', cause);} finally {await file.close();}
}
async function unpack(bytes: Uint8Array, output: string): Promise<void> {
  const invalid = (cause: unknown) => store.error('plugin_archive_invalid', `插件 RAX/ZIP 无效：${String(cause)}`);
  let archive: yauzl.ZipFile;
  try {archive = await new Promise((resolve, reject) => yauzl.fromBuffer(Buffer.from(bytes), {lazyEntries: true, autoClose: false, decodeStrings: false}, (cause, zip) => cause || zip === undefined ? reject(cause) : resolve(zip)));} catch (cause) {throw invalid(cause);}
  try {
    if (archive.entryCount > 4096) throw store.error('runtime_plugin_package_limit', '插件 ZIP 超过4096项限制。');
    let total = 0n;
    for (let index = 0; index < archive.entryCount; index++) {
      const entry = await new Promise<yauzl.Entry>((resolve, reject) => {
        const failed = (cause: Error) => {archive.off('entry', found); reject(invalid(cause));};
        const found = (value: yauzl.Entry) => {archive.off('error', failed); resolve(value);};
        archive.once('error', failed); archive.once('entry', found); archive.readEntry();
      });
      let name: string; try {name = yauzl.getFileNameLowLevel(entry.generalPurposeBitFlag, entry.fileNameRaw, entry.extraFields, true);} catch (cause) {throw invalid(cause);}
      const relative = name.replace(/\/+$/u, ''); files.relativePath(relative);
      const mode = entry.externalFileAttributes >>> 16, type = mode & 0o170000;
      if (![0, 0o100000, 0o040000].includes(type)) throw files.unsupported().resource(relative);
      if (name.endsWith('/')) {try {await mkdir(join(output, relative), {recursive: true});} catch (cause) {throw files.io('ZIP子目录创建', cause);} continue;}
      total += BigInt(entry.uncompressedSize);
      if (total > 256n * 1024n * 1024n || entry.uncompressedSize > files.MAX_RESOURCE_BYTES) throw store.error('runtime_plugin_package_limit', '插件 ZIP 超过资源大小限制。');
      let input; try {input = await new Promise<Readable>((resolve, reject) => archive.openReadStream(entry, (cause, stream) => cause || stream === undefined ? reject(cause) : resolve(stream)));} catch (cause) {throw invalid(cause);}
      const chunks: Buffer[] = []; let length = 0;
      try {
        for await (const chunk of input) {const buffer = Buffer.from(chunk), take = Math.min(buffer.length, files.MAX_RESOURCE_BYTES + 1 - length); chunks.push(buffer.subarray(0, take)); length += take; if (length > files.MAX_RESOURCE_BYTES) break;}
      } catch (cause) {throw files.io('ZIP资源读取', cause);} finally {input.destroy();}
      if (length > files.MAX_RESOURCE_BYTES) throw files.unsupported().resource(relative);
      await write(output, relative, Buffer.concat(chunks, length));
    }
  } finally {archive.close();}
}
