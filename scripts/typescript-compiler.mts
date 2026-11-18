import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import path from 'node:path';

/** Resolve the pinned package's public CLI metadata; TypeScript 7 seals old bin/lib subpath imports. */
export function compilerExecutable(): string {
  const require = createRequire(import.meta.url);
  const metadataPath = require.resolve('typescript/package.json');
  const metadata: unknown = JSON.parse(readFileSync(metadataPath, 'utf8'));
  if (metadata === null || typeof metadata !== 'object' || !('version' in metadata)
    || metadata.version !== '7.0.2' || !('bin' in metadata) || metadata.bin === null
    || typeof metadata.bin !== 'object' || !('tsc' in metadata.bin) || typeof metadata.bin.tsc !== 'string') {
    throw new Error('TYPESCRIPT_NATIVE_PACKAGE_INVALID: expected TypeScript 7.0.2 public CLI');
  }
  return path.resolve(path.dirname(metadataPath), metadata.bin.tsc);
}
