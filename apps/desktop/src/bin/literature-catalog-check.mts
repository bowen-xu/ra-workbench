// Original src/bin/literature-catalog-check.rs, Workbench c54f796.
// Its original lib export and the real App owner both require debug_assertions + development-data.
import {requireDevelopmentBuild} from '../../../../services/core/src/app/development-build.mts';

try {
  requireDevelopmentBuild();
  const {run} = await import('../../../../services/core/src/app/literature-catalog-check.mts');
  await run();
} catch (cause) {
  process.stderr.write(`${cause instanceof Error ? cause.message : String(cause)}\n`);
  process.exit(1);
}
