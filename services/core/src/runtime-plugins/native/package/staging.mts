// Original core/runtime_plugins/native/package/staging.rs, Workbench c54f796.
import path from 'node:path';
import {open, readFile, chmod} from 'node:fs/promises';
import type {RuntimePluginCatalog} from '../../index.mts';
import {digest} from '../../files.mts';
import {NativeHostError} from '../diagnostics.mts';
import {NativeProfile} from '../profile.mts';
import type {StagedHost} from '../package.mts';
import {forCatalog, TemporaryDirectory} from '../staging.mts';
const NODE_SHEBANG = /^#!\/usr\/bin\/env[ \t]+node[ \t]*$/u;
function isNodeShebang(bytes: Uint8Array): boolean {
  const newline = bytes.indexOf(0x0a);
  const limit = newline === -1 ? Math.min(bytes.length, 128) : Math.min(newline, 128);
  const firstLine = Buffer.from(bytes.subarray(0, limit)).toString('utf8').replace(/\r$/u, '');
  return NODE_SHEBANG.test(firstLine);
}
function ioKind(cause: unknown): string {
  const code = typeof cause === 'object' && cause !== null && 'code' in cause ? cause.code : undefined;
  return code === 'ENOENT' ? 'NotFound' : code === 'EACCES' || code === 'EPERM' ? 'PermissionDenied' : code === 'EEXIST' ? 'AlreadyExists'
    : code === 'EWOULDBLOCK' || code === 'EAGAIN' ? 'WouldBlock' : code === 'EINVAL' ? 'InvalidData' : 'Other';
}
export async function stageBytes(catalog: RuntimePluginCatalog, bytes: Uint8Array, profile: NativeProfile): Promise<StagedHost> {
  if (process.platform === 'win32') throw NativeHostError.forProfile(profile, 'plugin_host_platform_unsupported', '此平台尚未提供原生插件资源执行。');
  let session; try {session = await forCatalog(catalog);} catch (cause) {throw NativeHostError.forProfile(profile, 'plugin_host_stage_failed', `原生插件临时拥有者恢复失败：${ioKind(cause)}`);}
  let directory: TemporaryDirectory | undefined, inputDirectory: TemporaryDirectory | null = null;
  try {
    directory = await TemporaryDirectory.create(session.path(), 'research-native-host-'); await chmod(directory.path(), 0o700);
    const executable = path.join(directory.path(), NativeProfile.executableName(profile)), file = await open(executable, 'wx', 0o600);
    try {await file.writeFile(bytes); await file.sync(); await file.chmod(0o500);} finally {await file.close();}
    if (digest(await readFile(executable)) !== digest(bytes)) throw NativeHostError.forProfile(profile, 'plugin_host_resource_changed', '原生插件私有副本与已验证字节不一致。');
    if (profile !== NativeProfile.Preview) {inputDirectory = await TemporaryDirectory.create(session.path(), 'research-native-input-'); await chmod(inputDirectory.path(), 0o700);}
    return {directory, executable, inputDirectory, profile, session, nodeScript: isNodeShebang(bytes)};
  } catch (cause) {
    try {await inputDirectory?.[Symbol.asyncDispose]();} catch { /* Original TempDir Drop is best-effort. */ }
    try {await directory?.[Symbol.asyncDispose]();} catch { /* Original TempDir Drop is best-effort. */ }
    await session[Symbol.asyncDispose]();
    if (cause instanceof NativeHostError) throw cause; throw NativeHostError.forProfile(profile, 'plugin_host_stage_failed', `原生插件私有副本准备失败：${ioKind(cause)}`);
  }
}
