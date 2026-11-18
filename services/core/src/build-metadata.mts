// Original literature_export/capture.rs uses env!("CARGO_PKG_VERSION").
import {createRequire} from 'node:module';

const metadata: unknown = createRequire(import.meta.url)('../package.json');
if (typeof metadata !== 'object' || metadata === null || !('version' in metadata)
  || typeof metadata.version !== 'string' || metadata.version.length === 0) {
  throw new Error('CORE_BUILD_VERSION_MISSING');
}
export const APPLICATION_VERSION = metadata.version;
