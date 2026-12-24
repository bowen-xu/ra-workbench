import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {afterEach, describe, expect, it} from 'vitest';
import viteConfig from './vite.config.ts';
import {computeSdkDepsFingerprint, sdkDepsFingerprintPlugin} from './runtimeSdkPlugin.ts';

const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map(dir => fs.rm(dir, {recursive: true, force: true})));
});

describe('sdkDepsFingerprintPlugin', () => {
  it('rotates plugin name whenever local sdk-artifacts.json or runtime-sdk-surface.json changes', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ra-sdk-fingerprint-'));
    tempDirs.push(dir);
    await fs.mkdir(path.join(dir, 'tooling'), {recursive: true});
    const manifestPath = path.join(dir, 'sdk-artifacts.json');
    const surfacePath = path.join(dir, 'tooling/runtime-sdk-surface.json');
    await fs.writeFile(manifestPath, JSON.stringify({artifacts: [{name: '@research-assistant/core', sha256: 'aaa'}]}));
    await fs.writeFile(surfacePath, JSON.stringify({formatVersion: 1, facades: []}));

    const first = computeSdkDepsFingerprint(dir);
    expect(first).toMatch(/^[a-f0-9]{12}$/u);
    expect(computeSdkDepsFingerprint(dir)).toBe(first);
    expect(sdkDepsFingerprintPlugin(dir).name).toBe(`workbench-sdk-deps-fingerprint:${first}`);

    await fs.writeFile(manifestPath, JSON.stringify({artifacts: [{name: '@research-assistant/core', sha256: 'bbb'}]}));
    const afterManifestUpdate = computeSdkDepsFingerprint(dir);
    expect(afterManifestUpdate).not.toBe(first);

    await fs.writeFile(surfacePath, JSON.stringify({formatVersion: 1, facades: [{name: 'dictionary', exports: ['getDictionaryDownloadGateway']}]}));
    const afterSurfaceUpdate = computeSdkDepsFingerprint(dir);
    expect(afterSurfaceUpdate).not.toBe(afterManifestUpdate);
  });

  it('rotates fingerprint when installed @research-assistant/* files change even if manifests stay identical', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ra-sdk-installed-'));
    tempDirs.push(dir);
    const sdkDir = path.join(dir, 'sdk');
    const pnpmPkgDir = path.join(dir, 'node_modules', '.pnpm', '@research-assistant+core@0.1.0', 'node_modules', '@research-assistant', 'core');
    const workspacePkgDir = path.join(dir, 'packages', 'workbench-capabilities');
    const scopeDir = path.join(dir, 'apps', 'web', 'node_modules', '@research-assistant');
    await fs.mkdir(path.join(sdkDir, 'tooling'), {recursive: true});
    await fs.mkdir(path.join(pnpmPkgDir, 'lib'), {recursive: true});
    await fs.mkdir(workspacePkgDir, {recursive: true});
    await fs.mkdir(scopeDir, {recursive: true});
    await fs.writeFile(path.join(sdkDir, 'sdk-artifacts.json'), JSON.stringify({artifacts: [{name: '@research-assistant/core', sha256: 'same'}]}));
    await fs.writeFile(path.join(sdkDir, 'tooling', 'runtime-sdk-surface.json'), JSON.stringify({formatVersion: 1, facades: []}));
    await fs.writeFile(path.join(pnpmPkgDir, 'package.json'), JSON.stringify({name: '@research-assistant/core', version: '0.1.0'}));
    await fs.writeFile(path.join(pnpmPkgDir, 'lib', 'dictionary.js'), 'export const oldExport = 1;\n');
    await fs.writeFile(path.join(workspacePkgDir, 'package.json'), JSON.stringify({name: '@research-assistant/workbench-capabilities', version: '0.1.0'}));
    await fs.writeFile(path.join(workspacePkgDir, 'index.js'), 'export const cap = 1;\n');
    await fs.symlink(pnpmPkgDir, path.join(scopeDir, 'core'));
    await fs.symlink(workspacePkgDir, path.join(scopeDir, 'workbench-capabilities'));

    const before = computeSdkDepsFingerprint(sdkDir, scopeDir);
    expect(before).toMatch(/^[a-f0-9]{12}$/u);

    // Changing a live workspace link outside node_modules does not churn the SDK deps fingerprint.
    await fs.writeFile(path.join(workspacePkgDir, 'index.js'), 'export const cap = 2;\n');
    expect(computeSdkDepsFingerprint(sdkDir, scopeDir)).toBe(before);

    // Mirroring updated SDK files into node_modules/.pnpm rotates the fingerprint even with identical manifests.
    await fs.writeFile(path.join(pnpmPkgDir, 'lib', 'dictionary.js'), 'export const isBaseDictionaryWord = () => true;\n');
    const afterInstalledSync = computeSdkDepsFingerprint(sdkDir, scopeDir);
    expect(afterInstalledSync).not.toBe(before);
    expect(sdkDepsFingerprintPlugin(sdkDir, scopeDir).name).toBe(`workbench-sdk-deps-fingerprint:${afterInstalledSync}`);
  });

  it('produces a deterministic fallback digest when local sdk directory is missing', () => {
    const missingDir = path.join(os.tmpdir(), 'ra-sdk-fingerprint-does-not-exist');
    const first = computeSdkDepsFingerprint(missingDir);
    expect(first).toMatch(/^[a-f0-9]{12}$/u);
    expect(computeSdkDepsFingerprint(missingDir)).toBe(first);
  });

  it('mounts the fingerprint plugin in vite.config.ts for desktop-development and preview modes', () => {
    const expectedName = `workbench-sdk-deps-fingerprint:${computeSdkDepsFingerprint()}`;
    for (const mode of ['desktop-development', 'development'] as const) {
      const resolved = typeof viteConfig === 'function'
        ? viteConfig({command: 'serve', mode, isSsrBuild: false, isPreview: false})
        : viteConfig;
      const plugins = (Array.isArray(resolved.plugins) ? resolved.plugins : []).flat(Infinity);
      const names = plugins
        .filter((plugin): plugin is {name: string} => plugin !== null && typeof plugin === 'object' && 'name' in plugin)
        .map(plugin => plugin.name);
      expect(names).toContain(expectedName);
    }
  });
});
