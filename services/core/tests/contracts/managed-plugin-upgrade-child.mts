import {RuntimePluginCatalog} from '../../src/runtime-plugins/index.mts';
import {setUpgradeInterruptionHookForTests, type UpgradePhase} from '../../src/runtime-plugins/management/store.mts';

const [source, managedRoot, requestedPhase] = process.argv.slice(2);
if (source === undefined || managedRoot === undefined || requestedPhase === undefined
  || !['staged', 'renamed', 'registry-committed'].includes(requestedPhase)) throw new Error('UPGRADE_CHILD_ARGUMENT_INVALID');
const catalog = new RuntimePluginCatalog(null);
await catalog.attachManagedRoot(managedRoot);
const phase = requestedPhase as UpgradePhase;
setUpgradeInterruptionHookForTests(value => {if (value === phase) process.kill(process.pid, 'SIGKILL');});
const listing = await catalog.managedPlugins();
await catalog.installManagedPlugin(source, listing.revision);
