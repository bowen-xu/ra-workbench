import {execFileSync} from 'node:child_process';
import {readFile, readdir, rm} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {compilerExecutable} from './typescript-compiler.mts';
import {copyCoreResources, emitIncrementalProject, withCoreBuildLock, writeChanged} from './core-build-cache.mts';

const root = fileURLToPath(new URL('../', import.meta.url));
const service = path.join(root, 'services/core');
const output = path.join(service, 'lib');
const compiler = compilerExecutable();
const arguments_ = process.argv.slice(2);
const testConfigurations = new Map([
  ['--with-bootstrap-tests', 'services/core/tsconfig.runtime-tests.json'],
  ['--with-content-tests', 'services/core/tsconfig.content-tests.json'],
  ['--with-agent-model-tests', 'services/core/tsconfig.agent-model-tests.json'],
  ['--with-agent-transport-tests', 'services/core/tsconfig.agent-transport-tests.json'],
  ['--with-agent-workspace-tests', 'services/core/tsconfig.agent-workspace-tests.json'],
  ['--with-agent-mcp-tests', 'services/core/tsconfig.agent-mcp-tests.json'],
  ['--with-agent-catalog-child-tests', 'services/core/tsconfig.agent-catalog-child-tests.json'],
  ['--with-agent-command-tests', 'services/core/tsconfig.agent-command-tests.json'],
  ['--with-agent-task-tests', 'services/core/tsconfig.agent-task-tests.json'],
  ['--with-agent-catalog-tests', 'services/core/tsconfig.agent-catalog-tests.json'],
  ['--with-agent-values-tests', 'services/core/tsconfig.agent-values-tests.json'],
  ['--with-agent-resources-tests', 'services/core/tsconfig.agent-resources-tests.json'],
  ['--with-agent-checkpoint-tests', 'services/core/tsconfig.agent-checkpoint-tests.json'],
  ['--with-agent-service-tests', 'services/core/tsconfig.agent-service-tests.json'],
  ['--with-agent-context-tests', 'services/core/tsconfig.agent-context-tests.json'],
  ['--with-agent-queue-tests', 'services/core/tsconfig.agent-queue-tests.json'],
  ['--with-agent-profile-tests', 'services/core/tsconfig.agent-profile-tests.json'],
  ['--with-agent-execution-tests', 'services/core/tsconfig.agent-execution-tests.json'],
  ['--with-agent-note-submission-tests', 'services/core/tsconfig.agent-note-submission-tests.json'],
  ['--with-agent-context-budget-tests', 'services/core/tsconfig.agent-context-budget-tests.json'],
  ['--with-agent-process-tests', 'services/core/tsconfig.agent-process-tests.json'],
  ['--with-agent-input-queue-tests', 'services/core/tsconfig.agent-input-queue-tests.json'],
  ['--with-agent-history-control-tests', 'services/core/tsconfig.agent-history-control-tests.json'],
  ['--with-agent-compaction-command-tests', 'services/core/tsconfig.agent-compaction-command-tests.json'],
  ['--with-agent-context-windows-tests', 'services/core/tsconfig.agent-context-windows-tests.json'],
  ['--with-agent-canonical-history-tests', 'services/core/tsconfig.agent-canonical-history-tests.json'],
  ['--with-agent-hook-audit-tests', 'services/core/tsconfig.agent-hook-audit-tests.json'],
  ['--with-agent-shell-skills-tests', 'services/core/tsconfig.agent-shell-skills-tests.json'],
  ['--with-agent-command-tail-tests', 'services/core/tsconfig.agent-command-tail-tests.json'],
  ['--with-agent-authentication-tests', 'services/core/tsconfig.agent-authentication-tests.json'],
  ['--with-agent-cancellation-tests', 'services/core/tsconfig.agent-cancellation-tests.json'],
  ['--with-agent-git-lifecycle-tests', 'services/core/tsconfig.agent-git-lifecycle-tests.json'],
  ['--with-agent-repository-storage-tests', 'services/core/tsconfig.agent-repository-storage-tests.json'],
  ['--with-agent-repository-submissions-steering-tests', 'services/core/tsconfig.agent-repository-submissions-steering-tests.json'],
  ['--with-agent-paper-migration-tests', 'services/core/tsconfig.agent-paper-migration-tests.json'],
  ['--with-agent-text-tools-tests', 'services/core/tsconfig.agent-text-tools-tests.json'],
  ['--with-writing-runtime-tests', 'services/core/tsconfig.writing-runtime-tests.json'],
  ['--with-native-runtime-tests', 'services/core/tsconfig.native-runtime-tests.json'],
  ['--with-sql-original-tests', 'services/core/tsconfig.sql-original-tests.json'],
  ['--with-fixture-values-tests', 'services/core/tsconfig.fixture-values-tests.json'],
  ['--with-ai-reading-tests', 'services/core/tsconfig.ai-reading-tests.json'],
  ['--with-authenticated-tests', 'services/core/tsconfig.authenticated-tests.json'],
  ['--with-docling-tests', 'services/core/tsconfig.docling-tests.json'],
  ['--with-context-tests', 'services/core/tsconfig.context-tests.json'],
  ['--with-note-catalog-tests', 'services/core/tsconfig.note-catalog-tests.json'],
  ['--with-structured-tests', 'services/core/tsconfig.structured-tests.json'],
  ['--with-public-entry-tests', 'services/core/tsconfig.public-entry-tests.json'],
  ['--with-browser-tests', 'services/core/tsconfig.browser-tests.json'],
  ['--with-catalog-resource-tests', 'services/core/tsconfig.catalog-resource-tests.json'],
  ['--with-attachment-resource-tests', 'services/core/tsconfig.attachment-resource-tests.json'],
  ['--with-note-export-tests', 'services/core/tsconfig.note-export-tests.json'],
  ['--with-pure-tests', 'services/core/tsconfig.pure-tests.json'],
  ['--with-system-documents-tests', 'services/core/tsconfig.system-documents-tests.json'],
  ['--with-hbs-command-tests', 'services/core/tsconfig.hbs-command-tests.json'],
  ['--with-hbs-storage-tests', 'services/core/tsconfig.hbs-storage-tests.json'],
]);
const allowed = new Set(['--incremental', ...testConfigurations.keys()]);
if (new Set(arguments_).size !== arguments_.length || arguments_.some(value => !allowed.has(value))
  || arguments_.filter(value => testConfigurations.has(value)).length > 1) {
  throw new Error('CORE_BUILD_ARGUMENT_INVALID');
}
const incremental = arguments_.includes('--incremental');
const coreConfiguration = testConfigurations.get(arguments_.find(value => testConfigurations.has(value)) ?? '')
  ?? 'services/core/tsconfig.build.json';

// Build the same public producers consumed by Core, including the pure Docling
// model contract. This does not build or start the Docling engine or any model.
await withCoreBuildLock(root, async signal => {
  for (const [key, directory, configuration] of [
    ['node-runtime', 'packages/node-runtime', 'packages/node-runtime/tsconfig.json'],
    ['agent-core', 'packages/agent-core', 'packages/agent-core/tsconfig.build.json'],
    ['data-runtime', 'packages/data-runtime', 'packages/data-runtime/tsconfig.build.json'],
    ['tiny-skia', 'packages/tiny-skia', 'packages/tiny-skia/tsconfig.build.json'],
    ['docling-model-contract', 'services/docling', 'services/docling/tsconfig.model-resources.json'],
    ['core', 'services/core', coreConfiguration],
  ] as const) {
    signal.throwIfAborted();
    const compile = (extra: readonly string[] = []) => execFileSync(compiler,
      ['-p', configuration, '--pretty', 'false', '--noEmitOnError', ...extra], {cwd: root, stdio: 'inherit'});
    if (incremental) {
      // The pure model contract shares Docling's public lib with its complete
      // service. Compile this closure separately; never clear the service output.
      const outputDirectory = key === 'docling-model-contract' ? '.cache/core-build/docling-model-contract-output' : directory + '/lib';
      const result = await emitIncrementalProject({root, key, configuration, outputDirectory,
        sourceDirectories: key === 'core' ? [directory + '/src', directory + '/tests'] : [directory + '/src'],
        compile: buildInfo => {compile(['--incremental', '--tsBuildInfoFile', buildInfo, '--outDir', path.join(root, outputDirectory)]);},
        ...(key === 'core' ? {prepareResources: copyResources} : {}),
      });
      if (key === 'docling-model-contract') {
        const files = (await readdir(path.join(root, outputDirectory))).sort();
        if (JSON.stringify(files) !== JSON.stringify(['model-resources.d.mts', 'model-resources.mjs'])) throw new Error('CORE_MODEL_CONTRACT_OUTPUT_INVALID');
        for (const file of files) await writeChanged(path.join(root, directory, 'lib', file), await readFile(path.join(root, outputDirectory, file)));
      }
      console.log(`[core-build] ${key}: ${result.reused ? 'incremental' : 'rebuilt'} ${result.elapsedMs.toFixed(0)}ms`);
    } else {
      if (key === 'core') await rm(output, {recursive: true, force: true});
      compile();
      if (key === 'core') await copyResources();
    }
    signal.throwIfAborted();
  }
});

// URL-relative original resources retain their source paths and bytes. Code is
// emitted only by TypeScript, never copied into the executable artifact as TS.
async function copyResources(): Promise<void> {
  for (const directory of ['src', 'tests']) await copyCoreResources(path.join(service, directory), path.join(output, directory));
  const metadata = JSON.parse(await readFile(path.join(service, 'package.json'), 'utf8')) as {imports: Record<string, string>};
  const imports = Object.fromEntries(Object.entries(metadata.imports).map(([name, target]) => [name, target.replace(/\.mts$/u, '.mjs')]));
  await writeChanged(path.join(output, 'package.json'), Buffer.from(JSON.stringify({...metadata, imports}, null, 2) + '\n'));
}
process.stdout.write('Core runtime emitted at services/core/lib (production profile).\n');
