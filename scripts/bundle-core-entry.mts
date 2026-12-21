import {rm, realpath, stat} from 'node:fs/promises';
import {createRequire, findPackageJSON} from 'node:module';
import path from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';

/**
 * Native addons, WASM runtimes, worker-spawning workspace packages, and Node
 * CJS/network packages that must stay external to the Core ESM bundle. All
 * other pure-JS workspace, SDK, and utility dependencies (including transitive
 * deps like `cborg` or `@noble/hashes`) are bundled into `bundle/` so pnpm's
 * strict node_modules layout never breaks runtime resolution and V8 loads a
 * handful of chunks instead of 1,500+ individual ESM files.
 */
const EXTERNAL_PACKAGES = new Set([
  '@appthreat/sqlite3',
  '@lancedb/lancedb',
  '@research-assistant/data-runtime',
  '@research-assistant/node-runtime',
  '@research-assistant/note-query',
  '@research-assistant/tiny-skia',
  'apache-arrow',
  'koffi',
  'node-pty',
  'onnxruntime-node',
  'rregex',
  'undici',
  'ws',
  'yauzl',
  'yazl',
]);

function isExternalBareSpecifier(specifier: string): boolean {
  for (const name of EXTERNAL_PACKAGES) {
    if (specifier === name || specifier.startsWith(`${name}/`)) return true;
  }
  return false;
}

function toPosixRelative(fromDirectory: string, targetPath: string): string {
  const relative = path.relative(fromDirectory, targetPath).split(path.sep).join('/');
  return relative.startsWith('.') ? relative : `./${relative}`;
}

/**
 * Rewrite relative `import.meta.url` asset/worker lookups inside
 * `services/core/lib/src/**` so they resolve identically from any chunk emitted
 * inside `<coreLibDirectory>/bundle/` (root `electron-entry.mjs` or flat chunks
 * inside the same `bundle/` directory).
 */
function rewriteRelativeMetaUrls(code: string, moduleId: string, coreLibDirectory: string, bundleDirectory: string): string {
  const normalizedLib = path.resolve(coreLibDirectory);
  const normalizedId = path.resolve(moduleId);
  if (!normalizedId.startsWith(normalizedLib + path.sep)) return code;
  const moduleDir = path.dirname(normalizedId);
  let rewritten = code.replace(
    /new\s+URL\(\s*(['"`])(\.\.?\/[^'"`$]+)(\$\{[^}]+\})?\1(\s*\+[^,)]+)?\s*,\s*import\.meta\.url\s*\)/gu,
    (_full, quote: string, staticPrefix: string, dynamicSuffix: string | undefined, concatSuffix: string | undefined) => {
      const target = path.resolve(moduleDir, staticPrefix);
      const preserveTrailingSlash = staticPrefix.endsWith('/') && !target.endsWith(path.sep);
      const nextPrefix = toPosixRelative(bundleDirectory, target) + (preserveTrailingSlash ? '/' : '');
      return `new URL(${quote}${nextPrefix}${dynamicSuffix ?? ''}${quote}${concatSuffix ?? ''}, import.meta.url)`;
    },
  );
  rewritten = rewritten.replace(
    /createRequire\(\s*import\.meta\.url\s*\)\(\s*(['"])(\.\.?\/[^'"]+)\1\s*\)/gu,
    (_full, quote: string, rel: string) => {
      const target = path.resolve(moduleDir, rel);
      const nextRel = toPosixRelative(bundleDirectory, target);
      return `createRequire(import.meta.url)(${quote}${nextRel}${quote})`;
    },
  );
  return rewritten;
}

async function loadRolldown(workbenchRoot: string): Promise<{rolldown: (options: Record<string, unknown>) => Promise<{write(output: Record<string, unknown>): Promise<{output: readonly {readonly fileName: string}[]}>; close(): Promise<void>}>}> {
  const vitePkg = findPackageJSON('vite', path.join(workbenchRoot, 'package.json'));
  if (vitePkg === undefined) throw new Error('CORE_BUNDLE_VITE_MISSING');
  const rolldownPkg = findPackageJSON('rolldown', await realpath(vitePkg));
  if (rolldownPkg === undefined) throw new Error('CORE_BUNDLE_ROLLDOWN_MISSING');
  const require = createRequire(await realpath(rolldownPkg));
  const resolved = require.resolve('rolldown');
  return await import(pathToFileURL(resolved).href) as {
    rolldown: (options: Record<string, unknown>) => Promise<{write(output: Record<string, unknown>): Promise<{output: readonly {readonly fileName: string}[]}>; close(): Promise<void>}>;
  };
}

/**
 * Bundles the 1,000+ emitted Core `.mjs` modules into a flat ESM bundle under
 * `<coreLibDirectory>/bundle/electron-entry.mjs` while keeping native addons,
 * worker scripts, and third-party dependencies external. All chunks sit directly
 * in `bundle/` so rewritten `../src/...` relative `import.meta.url` paths stay
 * identical across the entry and every lazy chunk.
 */
export async function bundleCoreEntry(options: {readonly workbenchRoot: string; readonly coreLibDirectory: string}): Promise<string> {
  const {workbenchRoot, coreLibDirectory} = options;
  const entry = path.join(coreLibDirectory, 'src/app/electron-entry.mjs');
  const bundleDirectory = path.join(coreLibDirectory, 'bundle');
  const outputFile = path.join(bundleDirectory, 'electron-entry.mjs');
  await stat(entry);
  await rm(bundleDirectory, {recursive: true, force: true});
  const {rolldown} = await loadRolldown(workbenchRoot);
  const startedAt = performance.now();
  const build = await rolldown({
    input: entry,
    platform: 'node',
    external: (id: string) => {
      if (id.startsWith('node:')) return true;
      if (id.startsWith('.') || path.isAbsolute(id) || id.startsWith('#')) return false;
      return isExternalBareSpecifier(id);
    },
    plugins: [{
      name: 'core-relative-meta-url-rewrite',
      transform(code: string, id: string) {
        if (!code.includes('import.meta.url')) return null;
        const next = rewriteRelativeMetaUrls(code, id, coreLibDirectory, bundleDirectory);
        return next === code ? null : {code: next};
      },
    }],
  });
  let chunkCount = 0;
  try {
    const written = await build.write({
      dir: bundleDirectory,
      format: 'es',
      entryFileNames: 'electron-entry.mjs',
      chunkFileNames: '[name]-[hash].mjs',
    });
    chunkCount = written.output.length;
  } finally {
    await build.close();
  }
  const bytes = (await stat(outputFile)).size;
  console.log(`[core-bundle] ${outputFile} (${chunkCount} files, entry ${(bytes / 1024 / 1024).toFixed(2)} MiB) in ${(performance.now() - startedAt).toFixed(0)}ms`);
  return outputFile;
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  const workbenchRoot = fileURLToPath(new URL('../', import.meta.url));
  const coreLibDirectory = process.argv[2] ? path.resolve(process.argv[2]) : path.join(workbenchRoot, 'services/core/lib');
  await bundleCoreEntry({workbenchRoot, coreLibDirectory});
}
