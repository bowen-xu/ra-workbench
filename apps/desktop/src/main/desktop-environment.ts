import {readFileSync} from 'node:fs';
import path from 'node:path';

/** The identifiers used by the Tauri application and its Electron successor. */
export const DESKTOP_PRODUCTION_IDENTIFIER = 'com.bowenxu.research-assistant';
export const DESKTOP_DEVELOPMENT_IDENTIFIER = 'com.bowenxu.research-assistant.dev';

/**
 * Unpacked `.app` bundles that reuse `Electron.app` without an `app.asar` or a
 * renamed binary report `app.isPackaged === false` in Electron. Read the
 * explicit distribution marker written by `bundle-release.mts` so production
 * bundles always open the production `com.bowenxu.research-assistant` profile.
 */
export function isProductionDistribution(applicationRoot: string): boolean {
  try {
    const manifest = JSON.parse(readFileSync(path.join(applicationRoot, 'package.json'), 'utf8')) as {
      readonly researchAssistantDistribution?: unknown;
    };
    return manifest.researchAssistantDistribution === 'production';
  } catch {
    return false;
  }
}

export interface DesktopEnvironment {
  readonly identifier: string;
  readonly name: string;
  readonly userDataDirectory: string;
  readonly usesDevelopmentData: boolean;
}

/**
 * Resolve the persistent profile before Electron opens Core. The production
 * profile deliberately keeps the old Tauri identifier directory so an
 * existing installation is upgraded in place. Development profiles remain
 * isolated and may be redirected to a checked-in test directory.
 */
export function desktopEnvironment(input: {
  readonly isPackaged: boolean;
  readonly appDataDirectory: string;
  readonly developmentDataDirectory?: string | undefined;
}): DesktopEnvironment {
  const usesDevelopmentData = input.developmentDataDirectory !== undefined || !input.isPackaged;
  if (usesDevelopmentData) {
    return {
      identifier: DESKTOP_DEVELOPMENT_IDENTIFIER,
      name: 'Research Assistant Dev',
      userDataDirectory: input.developmentDataDirectory ?? path.join(input.appDataDirectory, 'Research Assistant Dev'),
      usesDevelopmentData: true,
    };
  }
  return {
    identifier: DESKTOP_PRODUCTION_IDENTIFIER,
    name: 'Research Assistant',
    userDataDirectory: path.join(input.appDataDirectory, DESKTOP_PRODUCTION_IDENTIFIER),
    usesDevelopmentData: false,
  };
}

/**
 * Resolve Core directory paths for the selected profile. Production keeps
 * `data` and `configuration` at the profile root to match the existing Tauri
 * layout (`research-assistant.sqlite3`, `ai-credentials.json`, `.agents`,
 * `codex-catalog-versions.json`). Development profiles isolate them in
 * dedicated subdirectories so unpacked dev plugins (`profile/plugins`) do not
 * collide with the managed plugin store (`profile/data/plugins`).
 */
export function desktopInitializationPaths(input: {
  readonly usesDevelopmentData: boolean;
  readonly profile: string;
  readonly home: string;
  readonly resources: string;
}) {
  return {
    data: input.usesDevelopmentData ? path.join(input.profile, 'data') : input.profile,
    configuration: input.usesDevelopmentData ? path.join(input.profile, 'configuration') : input.profile,
    cache: path.join(input.profile, 'cache'),
    home: input.home,
    resources: input.resources,
    development: input.profile,
  };
}
