import path from 'node:path';

/** The identifiers used by the Tauri application and its Electron successor. */
export const DESKTOP_PRODUCTION_IDENTIFIER = 'com.bowenxu.research-assistant';
export const DESKTOP_DEVELOPMENT_IDENTIFIER = 'com.bowenxu.research-assistant.dev';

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
