import {execFileSync} from 'node:child_process';
import {readFile, realpath} from 'node:fs/promises';
import path from 'node:path';

/** Reuse the verified disposable bootstrap; every owned runtime comes from the
 * newly built immutable generation, not the launcher's older Core/renderer. */
export async function desktopDevelopmentLauncher(root: string, generation: string): Promise<string> {
  if (process.platform !== 'darwin' || process.arch !== 'arm64') throw new Error('DESKTOP_DEV_LAUNCHER_PLATFORM_UNVERIFIED');
  const bundle = path.join(root, '.tmp/Research Assistant Dev.app');
  const entries = ['apps/desktop/src/main/index.js', 'apps/desktop/src/main/development-bootstrap.js'];
  let matches = false;
  try {matches = (await Promise.all(entries.map(async entry => (await readFile(path.join(bundle, 'Contents/Resources/app', entry))).equals(await readFile(path.join(generation, entry)))))).every(Boolean);}
  catch (cause) {if (!(cause instanceof Error) || !('code' in cause) || cause.code !== 'ENOENT') throw cause;}
  if (!matches) execFileSync(process.execPath, ['scripts/bundle-development.mts'], {cwd: root, stdio: 'inherit'});
  if (!(await Promise.all(entries.map(async entry => (await readFile(path.join(bundle, 'Contents/Resources/app', entry))).equals(await readFile(path.join(generation, entry)))))).every(Boolean)) throw new Error('DESKTOP_DEV_BOOTSTRAP_CHANGED');
  const resolved = await realpath(bundle), temporary = await realpath(path.join(root, '.tmp'));
  if (!resolved.startsWith(temporary + path.sep)) throw new Error('DESKTOP_DEV_BUNDLE_PATH_INVALID');
  const identifier = execFileSync('/usr/libexec/PlistBuddy', ['-c', 'Print :CFBundleIdentifier', path.join(resolved, 'Contents/Info.plist')], {encoding: 'utf8'}).trim();
  if (identifier !== 'com.bowenxu.research-assistant.dev') throw new Error('DESKTOP_DEV_BUNDLE_ID_INVALID');
  execFileSync('/usr/bin/codesign', ['--verify', '--deep', '--strict', resolved], {stdio: 'pipe'});
  return path.join(resolved, 'Contents/MacOS/Electron');
}
