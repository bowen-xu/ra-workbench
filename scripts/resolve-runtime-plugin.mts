import {readdir, readFile} from 'node:fs/promises';
import path from 'node:path';

export type RuntimePluginRole = 'project' | 'source';

export interface RuntimePluginArtifact {
  readonly root: string;
  readonly packageRoot: string;
  readonly packageId: string;
}

/** Resolve an installed development artifact by its generic native role. */
export async function resolveRuntimePlugin(role: RuntimePluginRole): Promise<RuntimePluginArtifact> {
  const pluginsRoot = path.resolve(import.meta.dirname, '../../plugins');
  for (const entry of await readdir(pluginsRoot, {withFileTypes: true})) {
    if (!entry.isDirectory() || !entry.name.startsWith('ra-')) continue;
    const root = path.join(pluginsRoot, entry.name);
    try {
      const latest = JSON.parse(await readFile(path.join(root, 'artifacts/plugin/latest.json'), 'utf8')) as {readonly package: string};
      const packageRoot = path.join(root, 'artifacts/plugin', latest.package);
      const manifest = JSON.parse(await readFile(path.join(packageRoot, 'manifest.json'), 'utf8')) as {
        readonly id?: unknown;
        readonly native?: {readonly role?: unknown};
      };
      if (manifest.native?.role === role && typeof manifest.id === 'string') return {root, packageRoot, packageId: manifest.id};
    } catch {
      // A plugin without a current artifact is not a candidate for this check.
    }
  }
  throw new Error(`RUNTIME_PLUGIN_ROLE_UNAVAILABLE:${role}`);
}
