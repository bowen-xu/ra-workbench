/** Explicit Core fixture root in source and the original strict lib/ output profile. */
import {fileURLToPath} from 'node:url';

export function testRepositoryRoot(): string {
  return fileURLToPath(new URL(import.meta.url.endsWith('.mjs') ? '../../../../../' : '../../../../', import.meta.url));
}
