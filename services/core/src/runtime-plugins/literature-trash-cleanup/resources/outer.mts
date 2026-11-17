// Original trash_cleanup/resources/outer.rs. Keep resource loading and failure order unchanged.
import type {RuntimePluginCatalog, RuntimePluginPackage} from '../../index.mts';
import type {AcceptedDataResource} from '../../data.mts';
import {TEXT, INTEGER, load as loadResource} from '../resources.mts';
export async function load(catalog: RuntimePluginCatalog, package_: RuntimePluginPackage, statements: Map<string, AcceptedDataResource>): Promise<void> {
  const add = async (name: string, sha: string, access: 'read' | 'write', parameters: number, columns: readonly ('text' | 'integer')[]) => {const resource = await loadResource(catalog, package_, name, sha, access, Array.from({length: parameters}, () => TEXT), columns.map(type => type === 'text' ? TEXT : INTEGER)); statements.set(resource.grant().id, resource);};
  await add('expired-ids', '37bbb4d3b5f440c0a49631e816fe92ef78ddbd3179ce39806c1616cf8bf140ab', 'read', 0, ['text']);
  await add('item-exists', '80173affeca72358c1f958dbd4ec8d9504d17be12244789698f38cdc0ef79d1b', 'read', 1, ['integer']);
  await add('deletion-impact', '2b5366a7de8420bed5af4f4724afd017840ac352b9f07a9e040b6b2eae22c339', 'read', 1, ['integer', 'integer', 'integer', 'integer', 'integer', 'integer']);
  await add('content-objects', '899e593e065f0734d9b4521698678150c9ef0b38d3878f6a1206efc10932221f', 'read', 1, ['text', 'integer']);
  await add('fts-delete', '715c7a5add6de4717ac9e65b14e27cfabe82ede482fda066a46ae900837ea9fe', 'write', 1, []);
  await add('item-delete', '6351ed616e968ef619a1c149e5942d514c2db1836b7af315a1d4698121bbac5f', 'write', 1, []);
  await add('gc-scheduled', '171d66e24c80a9146022d870be9313bbe864f2d7f95b8732e256d627fe156b2a', 'read', 1, ['integer']);
  await add('orphan-creators-delete', '46d28c4db84c18d27d8fe4fab81690321c19eb44d6863a7a2e64d508f4b42afe', 'write', 0, []);
  await add('orphan-tags-delete', 'abf09a1db1329b541b482791491f3115480cf9a539baf2b58d7780279aab97b0', 'write', 0, []);
}
