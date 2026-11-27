import {execFileSync} from 'node:child_process';
import {access, mkdir, readFile, rm} from 'node:fs/promises';
import path from 'node:path';

/** TypeScript 7 no longer exposes the legacy Compiler API from `typescript`.
 * Keep browser scripts as global namespace programs, but emit them through the
 * pinned CLI so build and tests use the same JavaScript. */
export async function transpileConnectorSources(root: string, names: readonly string[]): Promise<Map<string, string>> {
  return transpileConnectorFiles(root, names.map(name => `src/${name}.ts`));
}
export async function transpileConnectorFiles(root: string, files: readonly string[]): Promise<Map<string, string>> {
  const output = path.join(root, '.tmp/chrome-connector-tsc');
  await rm(output, {recursive: true, force: true}); await mkdir(output, {recursive: true});
  const compiler = path.join(root, 'node_modules/typescript/lib/tsc.js');
  execFileSync(process.execPath, [compiler, '--target', 'ES2022', '--module', 'es2022', '--lib', 'ES2022,DOM,DOM.Iterable',
    '--skipLibCheck', '--noCheck', '--outDir', output, '--pretty', 'false',
    path.join(root, 'apps/chrome-connector/src/upstream.d.ts'),
    ...files.map(file => path.join(root, 'apps/chrome-connector', file))], {cwd: root, stdio: 'inherit'});
  return new Map(await Promise.all(files.map(async file => {
    const name = path.basename(file, '.ts'), nested = path.join(output, file.slice(0, -3) + '.js'), flat = path.join(output, `${name}.js`);
    const emitted = await access(nested).then(() => nested, () => flat);
    return [name, await readFile(emitted, 'utf8')] as const;
  })));
}
