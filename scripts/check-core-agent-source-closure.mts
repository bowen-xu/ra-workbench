import {access, readFile} from 'node:fs/promises';
import {execFileSync} from 'node:child_process';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

type JsonRecord = Record<string, unknown>;
const root = fileURLToPath(new URL('../', import.meta.url));
const repositoryRoot = path.resolve(root, '..');
const readJson = async (relative: string): Promise<JsonRecord> => JSON.parse(await readFile(path.join(repositoryRoot, relative), 'utf8')) as JsonRecord;
const helperPaths = [
  'services/core/tests/original/agent/writing-submission-original/prepare-model-retention-original-node.mts',
  'services/core/tests/original/runtime-plugins/writing-projects/concurrency-original-node.mts',
  'services/core/tests/original/agent/writing-submission-original/execution-original-concurrency-node.mts',
  'services/core/tests/original/runtime-plugins/writing-projects/sqlite-fixture-backup-node.mts',
  'services/core/tests/original/runtime-plugins/native/staging-platform-node.mts',
  'services/core/tests/original/runtime-plugins/literature-trace/save-original-platform-node.mts',
] as const;
for (const relative of helperPaths) await access(path.join(root, relative));
const physicalBindingContract = 'services/core/tests/original/agent/execution-original/original-arc-contract.mts';
await access(path.join(root, physicalBindingContract));
const physicalBindingImplementation = 'services/core/tests/original/agent/execution-original/original-arc-node.mts';
await access(path.join(root, physicalBindingImplementation));
const sourceCompletion = await readJson('docs/migration/stages-3/core-agent-all-original-tests-source-completion.json');
const presence = await readJson('docs/migration/stages-3/core-agent-source-presence-audit.json');
const transfer = await readJson('docs/migration/stages-3/whole-source-transfer-gaps.json');
if (sourceCompletion.pendingOriginalCaseBodies !== 0) throw new Error('CORE_AGENT_SOURCE_PENDING_CASES');
if (sourceCompletion.duplicateExactIdentities !== 0) throw new Error('CORE_AGENT_SOURCE_DUPLICATE_IDENTITIES');
const counts = presence.counts as JsonRecord;
if (counts.missingOriginalExternalModules !== 0) throw new Error('CORE_AGENT_SOURCE_EXTERNAL_MODULE_GAP');
const conclusion = presence.conclusion as JsonRecord;
if ((conclusion.newConfirmedMissingProductionBodies as unknown[]).length !== 0
  || (conclusion.newConfirmedMissingProductionResources as unknown[]).length !== 0
  || conclusion.productionModuleWithoutExistingMappedOrFullNamespaceOwner !== 0) {
  throw new Error('CORE_AGENT_SOURCE_PRODUCTION_GAP');
}
if ((transfer.knownBodyTransferInProgress as unknown[]).length !== 0) throw new Error('CORE_AGENT_SOURCE_BODY_TRANSFER_IN_PROGRESS');
const syntaxTarget = path.join(root, 'services/core/tests/original/agent/repository-input-queue-original/cancel.test.mts');
execFileSync(process.execPath, ['--check', '--experimental-strip-types', syntaxTarget], {cwd: root, stdio: 'inherit'});
console.info(JSON.stringify({
  status: 'passed',
  sourceCommit: sourceCompletion.sourceCommit,
  originalTestCaseBodies: sourceCompletion.completeOriginalCaseBodies,
  pendingOriginalCaseBodies: sourceCompletion.pendingOriginalCaseBodies,
  duplicateExactIdentities: sourceCompletion.duplicateExactIdentities,
  productionModuleSources: counts.coreAgentProductionModuleSources,
  agentCoreProductionModuleSources: counts.agentCoreProductionModuleSources,
  missingOriginalExternalModules: counts.missingOriginalExternalModules,
  knownBodyTransferInProgress: (transfer.knownBodyTransferInProgress as unknown[]).length,
  physicalHelperFiles: helperPaths.length + 1,
  physicalBindingContracts: [physicalBindingContract],
  physicalBindingPending: [],
  physicalBindingImplementation,
  currentSyntaxRepair: 'repository-input-queue-original/cancel.test.mts',
  laterGates: ['compiler/runtime parity', 'Docling full engine binding', 'plugin and platform acceptance'],
}));
