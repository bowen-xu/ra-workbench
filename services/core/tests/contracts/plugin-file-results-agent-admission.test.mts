import assert from 'node:assert/strict';
import {readFile, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {test} from 'node:test';
import {fixture, writePackage} from './plugin-data-fixture.mts';
import {RuntimePluginCatalog} from '../../src/runtime-plugins/index.mts';
import {loadPluginData} from '../../src/plugin-data/declaration.mts';

test('file operations cannot be contributed as agent tools, context sources or session checks', async t => {
  const f = await fixture(t);
  const agent = (field: string, operation: string) => field === 'tools'
    ? {tools:[{name:'tool', description:'fixture', parameters:{type:'object'}, operation}]}
    : field === 'contextSources' ? {contextSources:[{kind:'note', operation}]}
      : {submissionKinds:[{kind:'fixture', instructions:'fixture', check:operation}]};
  for (const field of ['tools','contextSources','submissionKinds']) for (const kind of ['file','ordinary']) {
    const packages = join(f.packages, `${field}-${kind}`), directory = join(packages, 'fixture');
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
    if (kind === 'file') await assert.rejects(loadPluginData(catalog, package_), (cause: unknown) =>
      cause instanceof Error && 'code' in cause && cause.code === 'plugin_data_declaration_invalid' && cause.message.includes(`agent.${field}[0]`));
    else assert.ok(await loadPluginData(catalog, package_));
  }
});
