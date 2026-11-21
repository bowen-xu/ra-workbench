// Original core/dictionary.rs. Only immutable fixed dictionary assets are addressable.
import {OwnedTask} from './runtime-plugins/native/owned-task.mts';
export interface ImmutableDictionaryAssets {get(relativePath: string): {readonly bytes: Uint8Array} | null | Promise<{readonly bytes: Uint8Array} | null>}
export function validateAssetName(name: string): void {const bytes = Buffer.byteLength(name), spelling = bytes === 16 && name.startsWith('spelling-') && name.endsWith('.json') && /^[0-9]{2}$/u.test(name.slice(9, 11)) && Number(name.slice(9, 11)) >= 3 && Number(name.slice(9, 11)) <= 32, shard = bytes === 7 && /^[0-9a-f]{2}\.json$/u.test(name); if (name !== 'manifest.json' && !shard && !spelling) throw '无效的词库资源名称';}
export async function readDictionaryAsset(assets: ImmutableDictionaryAssets, name: string): Promise<string> {
  validateAssetName(name); const task = new OwnedTask(async () => {const asset = await assets.get(`dictionary/ecdict-v2/${name}`); if (asset === null) return {Err: '本地词库资源缺失，请重新准备词库'} as const; if (asset.bytes.byteLength > 2_000_000) return {Err: '本地词库资源大小无效'} as const; try {return {Ok: new TextDecoder('utf-8', {fatal: true, ignoreBOM: true}).decode(asset.bytes)} as const;} catch {return {Err: '本地词库编码无效'} as const;}}); let result; try {result = await task.take();} catch {throw '无法读取本地词库';} if ('Err' in result) throw result.Err; return result.Ok;
}
