import path from 'node:path';
import {transpileConnectorSources} from '../scripts/transpile-source.mts';

const root = path.resolve(import.meta.dirname, '../../..');
export function transpiledSources(names: readonly string[]): Promise<Map<string, string>> {
  return transpileConnectorSources(root, names);
}
