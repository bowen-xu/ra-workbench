import { isAbsolute, join } from 'node:path';
import { VectorError } from './error.mts';

/** Original Path::components policy; joins only normal relative components. */
export function controlledDatabasePath(indexRoot: string, relativePath: string): string {
  const parts = relativePath.split(process.platform === 'win32' ? /[\\/]+/ : /\/+/).filter(Boolean);
  if (isAbsolute(relativePath) || parts[0] === '.' || parts.some(part => part === '..')
    || process.platform === 'win32' && /^[a-z]:/i.test(relativePath)) {
    throw new VectorError('InvalidInput', 'LanceDB generation 路径无效');
  }
  return join(indexRoot, relativePath);
}
