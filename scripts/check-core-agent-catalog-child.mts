import {execFileSync} from 'node:child_process';
import {cp,mkdir,mkdtemp,readFile,readdir,rm,symlink,writeFile} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
if(process.argv.length!==2)throw new Error('CORE_AGENT_CATALOG_CHILD_CHECK_ARGUMENT_INVALID');
const root=fileURLToPath(new URL('../',import.meta.url));
execFileSync(process.execPath,['scripts/build-core-runtime.mts','--with-agent-catalog-child-tests'],{cwd:root,stdio:'inherit'});
const relative='tests/original/agent/catalog-child-original',lib=path.join(root,'services/core/lib');
const tests=(await readdir(path.join(lib,relative))).filter(name=>name.endsWith('.test.mjs')).sort().map(name=>path.join(lib,relative,name));
if(tests.length===0)throw new Error('CORE_AGENT_CATALOG_CHILD_TESTS_MISSING');
const args=['--no-experimental-strip-types','--test','--test-concurrency=1','--test-timeout=30000'];
const environment={...process.env,RA_CORE_TEST_SQL_ADAPTER:'worker'};
execFileSync(process.execPath,[...args,...tests],{cwd:root,stdio:'inherit',env:environment});
// Original cfg(test, debug_assertions, development-data): select an isolated copy of
// the exact emitted producers and their actual development modules, never the App build.
const temporaryRoot=path.join(root,'.tmp');await mkdir(temporaryRoot,{recursive:true});
const fixture=await mkdtemp(path.join(temporaryRoot,'core-agent-catalog-child-'));
try{
  await cp(lib,fixture,{recursive:true});
  await symlink(path.join(root,'services/core/node_modules'),path.join(fixture,'node_modules'),'dir');
  const manifestPath=path.join(fixture,'package.json');
  const manifest:unknown=JSON.parse(await readFile(manifestPath,'utf8'));
  if(manifest===null||typeof manifest!=='object')throw new Error('CORE_AGENT_CATALOG_CHILD_MANIFEST_INVALID');
  const imports:unknown=Reflect.get(manifest,'imports');
  if(imports===null||typeof imports!=='object')throw new Error('CORE_AGENT_CATALOG_CHILD_IMPORTS_INVALID');
  Reflect.set(imports,'#app-build-profile','./src/app/build-profiles/development.mjs');
  Reflect.set(imports,'#app-development-entries','./src/app/build-profiles/development-entries.mjs');
  await writeFile(manifestPath,JSON.stringify(manifest,null,2)+'\n');
  const preload=path.join(fixture,relative,'development-profile.mjs');
  execFileSync(process.execPath,[...args,'--import',preload,'--test-name-pattern','^preview_uses_original_terminal_watermark_before_mocking_archive$',path.join(fixture,relative,'archive.test.mjs')],{cwd:root,stdio:'inherit',env:environment});
}finally{await rm(fixture,{recursive:true,force:true});}
console.info(JSON.stringify({status:'passed',originalTestFiles:tests.length,developmentPreviewExecuted:true,emittedJavaScript:true}));
