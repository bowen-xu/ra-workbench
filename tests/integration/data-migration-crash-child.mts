import {migrateLegacyEnvironment} from '../../services/core/src/migration/migrate-legacy-environment.mts';
import {LegacyRuntimeExporter, readLegacyRuntimeDescriptor} from '../../services/core/src/migration/legacy-runtime-exporter.mts';

const [root, descriptorFile, stopPhase] = process.argv.slice(2);
if (!root || !descriptorFile || !stopPhase) throw new Error('DATA_MIGRATION_CHILD_ARGUMENTS');
const descriptor = await readLegacyRuntimeDescriptor(descriptorFile);
const environment = await migrateLegacyEnvironment({root, exporter: new LegacyRuntimeExporter(descriptor),
  afterPhase: async phase => {
    if (phase === stopPhase) {
      console.log('DATA_MIGRATION_PHASE ' + phase);
      await new Promise<void>(() => undefined);
    }
  }});
await environment.close();
throw new Error('DATA_MIGRATION_PHASE_NOT_REACHED');
