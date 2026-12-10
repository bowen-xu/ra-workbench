import fs from 'node:fs/promises';
/** Node equivalent of Path::exists without substituted filesystem results. */
export async function exists(path: string): Promise<boolean> {
  try {await fs.access(path); return true;}
  catch (cause) {if (cause instanceof Error && 'code' in cause && cause.code === 'ENOENT') return false; throw cause;}
}
