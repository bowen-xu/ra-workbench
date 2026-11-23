import {createRequire} from 'node:module';
import {realpath, stat} from 'node:fs/promises';
import path from 'node:path';

/** Launch the installed Electron runtime against the immutable source generation.
 * `bundle:dev` owns the separately packaged/signed temporary application; the
 * normal desktop dev loop must not rebuild that application implicitly. */
export async function desktopDevelopmentLauncher(root: string, generation: string): Promise<string> {
  if (process.platform !== 'darwin' || process.arch !== 'arm64') throw new Error('DESKTOP_DEV_LAUNCHER_PLATFORM_UNVERIFIED');
  const require = createRequire(path.join(root, 'package.json'));
  const electronPackage = path.dirname(require.resolve('electron'));
  const executable = path.join(electronPackage, 'dist/Electron.app/Contents/MacOS/Electron');
  await stat(executable);
  await stat(path.join(generation, 'package.json'));
  return executable;
}
