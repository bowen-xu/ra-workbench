import {describe, expect, it} from 'vitest';
import {DESKTOP_DEVELOPMENT_IDENTIFIER, DESKTOP_PRODUCTION_IDENTIFIER, desktopEnvironment} from '../src/main/desktop-environment.js';

describe('desktop persistent environment', () => {
  it('keeps the production profile in the old Tauri identifier directory', () => {
    expect(desktopEnvironment({isPackaged: true, appDataDirectory: '/Users/test/Library/Application Support'})).toEqual({
      identifier: DESKTOP_PRODUCTION_IDENTIFIER,
      name: 'Research Assistant',
      userDataDirectory: '/Users/test/Library/Application Support/com.bowenxu.research-assistant',
      usesDevelopmentData: false,
    });
  });

  it('isolates unpackaged and explicitly redirected development profiles', () => {
    expect(desktopEnvironment({isPackaged: false, appDataDirectory: '/Users/test/Library/Application Support'})).toMatchObject({
      identifier: DESKTOP_DEVELOPMENT_IDENTIFIER,
      name: 'Research Assistant Dev',
      userDataDirectory: '/Users/test/Library/Application Support/Research Assistant Dev',
      usesDevelopmentData: true,
    });
    expect(desktopEnvironment({isPackaged: true, appDataDirectory: '/ignored', developmentDataDirectory: '/tmp/research-assistant-fixture'})).toMatchObject({
      identifier: DESKTOP_DEVELOPMENT_IDENTIFIER,
      userDataDirectory: '/tmp/research-assistant-fixture',
      usesDevelopmentData: true,
    });
  });
});
