import {execFileSync} from 'node:child_process';
import {readdir} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

if (process.argv.length !== 2) throw new Error('CORE_AGENT_WORKSPACE_CHECK_ARGUMENT_INVALID');
const root = fileURLToPath(new URL('../', import.meta.url));
execFileSync(process.execPath, ['scripts/build-core-runtime.mts', '--with-agent-workspace-tests'], {cwd: root, stdio: 'inherit'});
const tests:string[]=[];
for(const relative of ['tests/original/agent/workspace','tests/original/agent/process-original']){
  const entries=await readdir(path.join(root,'services/core',relative),{withFileTypes:true});
  const selected=entries.filter(entry=>entry.isFile()&&entry.name.endsWith('.test.mts'))
    .map(entry=>path.join(root,'services/core/lib',relative,entry.name.replace(/\.mts$/u,'.mjs'))).sort();
  if(selected.length===0)throw new Error('CORE_AGENT_WORKSPACE_TESTS_MISSING: '+relative);
  tests.push(...selected);
}
// Complete original process consumers, retaining their actual Hook launchers and stdin/drain owners.
for(const file of ['compaction-process.test.mjs','stop-process.test.mjs'])
  tests.push(path.join(root,'services/core/lib/tests/original/agent/hook-original',file));
const originalTestFiles=tests.length;
tests.push(path.join(root,'services/core/lib/tests/contracts/compile-workspace-bindings.test.mjs'));
// Real filesystem descriptors, SQL workers, PTYs and owned child processes.
// Run the complete check outside the sandbox; all data are isolated fixtures.
execFileSync(process.execPath, ['--no-experimental-strip-types', '--test', '--test-concurrency=1',
  '--test-timeout=30000', ...tests], {cwd: root, stdio: 'inherit',
    env: {...process.env, RA_CORE_TEST_SQL_ADAPTER: 'worker'}});
console.info(JSON.stringify({status: 'passed', originalTestFiles, contractTestFiles: 1, emittedJavaScript: true}));
