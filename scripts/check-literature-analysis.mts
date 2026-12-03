import {execFileSync} from 'node:child_process';
import {cp, mkdir, readFile, realpath, rm} from 'node:fs/promises';
import path from 'node:path';
import {resolveRuntimePlugin} from './resolve-runtime-plugin.mts';

const root=path.resolve(import.meta.dirname,'..');
const literatureRoot=(await resolveRuntimePlugin('source')).root;
const suppliedSource=process.env.RESEARCH_ASSISTANT_TEST_LITERATURE_PACKAGE;
if (suppliedSource === undefined) execFileSync('pnpm',['build'],{cwd:literatureRoot,stdio:'inherit'});
const latest=suppliedSource === undefined
  ? JSON.parse(await readFile(path.join(literatureRoot,'artifacts/plugin/latest.json'),'utf8')) as {package:string}
  : undefined;
const source=await realpath(suppliedSource ?? path.join(literatureRoot,'artifacts/plugin',latest!.package));
const artifactRoot=path.join(literatureRoot,'artifacts/plugin') + path.sep;
if (!path.isAbsolute(source) || !source.startsWith(artifactRoot)) throw new Error('literature artifact must be inside artifacts/plugin');
const packageRoot=path.join(root,'.tmp/literature-analysis-package/package');
await rm(path.dirname(packageRoot),{recursive:true,force:true}); await mkdir(path.dirname(packageRoot),{recursive:true});
await cp(source,packageRoot,{recursive:true});
execFileSync(process.execPath,['scripts/build-core-runtime.mts'],{cwd:root,stdio:'inherit'});
const tests=[
  'services/core/tests/original/runtime-plugins/literature-trace/context-metadata-original/actual-analysis-candidate.test.mts',
  'services/core/tests/original/runtime-plugins/literature-trace/context-metadata-original/actual-analysis-completion.test.mts',
  'services/core/tests/original/runtime-plugins/literature-trace/context-metadata-original/actual-analysis-history.test.mts',
  'services/core/tests/original/runtime-plugins/literature-trace/service-import-jobs-original.test.mts',
  'services/core/tests/original/runtime-plugins/literature-trace/service-doi-original.test.mts',
  'services/core/tests/original/runtime-plugins/literature-trace/service-reading-evidence-original.test.mts',
  'services/core/tests/original/recovery/optional-owner-original.test.mts',
] as const;
execFileSync(process.execPath,['--experimental-transform-types','--test','--test-concurrency=1',...tests],{cwd:root,stdio:'inherit',env:{...process.env,RA_CORE_TEST_SQL_ADAPTER:'worker',RESEARCH_ASSISTANT_RUN_ACTUAL_LITERATURE:'1',RESEARCH_ASSISTANT_TEST_LITERATURE_PACKAGE:packageRoot}});
console.log(JSON.stringify({status:'passed',scope:'literature-analysis-and-recovery',tests:tests.length,packageRoot}));
