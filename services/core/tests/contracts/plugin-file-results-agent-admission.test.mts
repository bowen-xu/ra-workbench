/** Exercise the post-gate decoder in a disposable emitted Core copy. The
 * production unsupported gate stays intact; no runtime override is added. */
import assert from 'node:assert/strict';
import {cp, mkdtemp, readFile, rm, symlink, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {test} from 'node:test';
import {RuntimePluginCatalog} from '../../src/runtime-plugins/index.mts';
import {loadPluginData} from '../../src/plugin-data/declaration.mts';
import {writePackage} from './plugin-data-fixture.mts';

test('file operations cannot be contributed as agent tools, context sources or session checks', async t => {
  const original = fileURLToPath(new URL('../../', import.meta.url));
  const workspace = await mkdtemp(join(tmpdir(), 'ra-file-agent-contract-'));
  t.after(() => rm(workspace, {recursive:true, force:true}));
  const clone = join(workspace, 'core');
  await cp(original, clone, {recursive:true, filter:source => source !== join(original,'node_modules')});
  await symlink(join(original,'node_modules'), join(clone,'node_modules'), 'dir');
  const modulePath = join(clone, 'src/plugin-data/declaration.mjs');
  const source = await readFile(modulePath, 'utf8');
  const gate = "throw RuntimePluginError.new('plugin_file_results_unsupported', '当前工作台尚不支持插件文件结果。').package(package_.packageKey);";
  assert.equal(source.split(gate).length, 2, 'exactly one unsupported gate is removed only from the disposable copy');
  await writeFile(modulePath, source.replace(gate, ''));
  const isolated = await import(pathToFileURL(modulePath).href) as {loadPluginData: typeof loadPluginData};
  const agent = (field: string, operation: string) => field === 'tools'
    ? {tools:[{name:'tool', description:'fixture', parameters:{type:'object'}, operation}]}
    : field === 'contextSources' ? {contextSources:[{kind:'note', operation}]}
      : {submissionKinds:[{kind:'fixture', instructions:'fixture', check:operation}]};
  for (const field of ['tools','contextSources','submissionKinds']) for (const kind of ['file','ordinary']) {
    const packages = join(workspace, `${field}-${kind}`), directory = join(packages, 'fixture');
    await writePackage(directory, 'sample', [], {backendProtocolVersion:2,
      statements:{source:['read','select 1',[],[['text',false]]]},
      operations:[['file_list','read','exact-json'],['ordinary','read','exact-json']],
      agent:agent(field, kind === 'file' ? 'file_list' : 'ordinary')});
    const manifestPath = join(directory,'manifest.json');
    const manifest = JSON.parse(await readFile(manifestPath,'utf8')) as {
      consumes:{required:unknown[]}; data:{fileResults?:unknown[]};
    };
    manifest.consumes.required.push({id:'core.plugin-file-results',version:1,provider:'core'});
    manifest.data.fileResults = [{name:'file',capability:'sample.storage',operation:'file_list',statement:'source'}];
    await writeFile(manifestPath, JSON.stringify(manifest));
    await using catalog = new RuntimePluginCatalog(packages);
    const package_ = (await catalog.discover()).packages[0]; assert.ok(package_);
    await assert.rejects(loadPluginData(catalog, package_), {code:'plugin_file_results_unsupported'});
    if (kind === 'file') await assert.rejects(isolated.loadPluginData(catalog, package_), (cause: unknown) =>
      cause instanceof Error && 'code' in cause && cause.code === 'plugin_data_declaration_invalid' && cause.message.includes(`agent.${field}[0]`));
    else assert.ok(await isolated.loadPluginData(catalog, package_));
  }
});
