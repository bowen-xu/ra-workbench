import {app} from 'electron';
import {fileURLToPath} from 'node:url';
import {startDevelopmentDesktop} from './development-entry.js';

// Direct Electron development uses the immutable generation as the app root.
// The packaged development bundle keeps its separate bootstrap entrypoint.
const applicationRoot = fileURLToPath(new URL('../../../../', import.meta.url));
try {
  await startDevelopmentDesktop(applicationRoot);
} catch (cause) {
  console.error(cause instanceof Error ? cause.stack ?? cause.message : cause);
  app.exit(1);
}
