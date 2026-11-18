// Original src/bin/workbench-composition-check.rs, Workbench c54f796.
import {DEBUG_ASSERTIONS} from '../../../../services/core/src/app/development-build.mts';

try {
  if (!DEBUG_ASSERTIONS) throw new Error('workbench composition acceptance is development-only');
  const {run} = await import('../../../../services/core/src/app/workbench-composition-check.mts');
  await run();
} catch (cause) {
  process.stderr.write(`${cause instanceof Error ? cause.message : String(cause)}\n`);
  process.exit(1);
}
