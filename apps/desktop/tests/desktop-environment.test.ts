import {mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {describe, expect, it} from 'vitest';
import {
  DESKTOP_DEVELOPMENT_IDENTIFIER,
  DESKTOP_PRODUCTION_IDENTIFIER,
  desktopEnvironment,
  desktopInitializationPaths,
  isProductionDistribution,
} from '../src/main/desktop-environment.js';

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

  it('detects explicit production distribution metadata even when Electron reports unpackaged', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'ra-dist-marker-'));
    try {
      expect(isProductionDistribution(dir)).toBe(false);
      writeFileSync(path.join(dir, 'package.json'), JSON.stringify({name: 'research-assistant-development', researchAssistantDistribution: 'development'}));
      expect(isProductionDistribution(dir)).toBe(false);
      writeFileSync(path.join(dir, 'package.json'), JSON.stringify({name: 'research-assistant', researchAssistantDistribution: 'production'}));
      expect(isProductionDistribution(dir)).toBe(true);
    } finally {
      rmSync(dir, {recursive: true, force: true});
    }
  });

  it('keeps production data and configuration at the profile root while isolating development subdirectories', () => {
    expect(desktopInitializationPaths({
      usesDevelopmentData: false,
      profile: '/Users/test/Library/Application Support/com.bowenxu.research-assistant',
      home: '/Users/test',
      resources: '/Applications/Research Assistant.app/Contents/Resources/app',
    })).toEqual({
      data: '/Users/test/Library/Application Support/com.bowenxu.research-assistant',
      configuration: '/Users/test/Library/Application Support/com.bowenxu.research-assistant',
      cache: '/Users/test/Library/Application Support/com.bowenxu.research-assistant/cache',
      home: '/Users/test',
      resources: '/Applications/Research Assistant.app/Contents/Resources/app',
      development: '/Users/test/Library/Application Support/com.bowenxu.research-assistant',
    });
    expect(desktopInitializationPaths({
      usesDevelopmentData: true,
      profile: '/Users/test/Library/Application Support/Research Assistant Dev',
      home: '/Users/test',
      resources: '/tmp/dev/app',
    })).toEqual({
      data: '/Users/test/Library/Application Support/Research Assistant Dev/data',
      configuration: '/Users/test/Library/Application Support/Research Assistant Dev/configuration',
      cache: '/Users/test/Library/Application Support/Research Assistant Dev/cache',
      home: '/Users/test',
      resources: '/tmp/dev/app',
      development: '/Users/test/Library/Application Support/Research Assistant Dev',
    });
  });
});
