// @vitest-environment node
import {describe, expect, it, vi} from 'vitest';
import type {BrowserWindow, PermissionCheckHandlerHandlerDetails, PermissionRequest, WebContents} from 'electron';
import {configureDesktopSessionPermissions, isAuthorizedDesktopOrigin, isDesktopPermissionAllowed} from '../src/main/desktop-permissions.js';

describe('desktop session permissions', () => {
  it('recognizes only the exact ra-workbench://app origin', () => {
    expect(isAuthorizedDesktopOrigin('ra-workbench://app')).toBe(true);
    expect(isAuthorizedDesktopOrigin('ra-workbench://app/')).toBe(true);
    expect(isAuthorizedDesktopOrigin('ra-workbench://app/index.html')).toBe(true);
    expect(isAuthorizedDesktopOrigin('ra-workbench://app/plugins/example-plugin/index.js')).toBe(true);

    for (const denied of [
      undefined,
      '',
      'not-a-url',
      'https://app/index.html',
      'http://localhost:5173/',
      'file:///index.html',
      'ra-workbench://other/index.html',
      'ra-workbench://app.evil.test/index.html',
      'ra-workbench://app:8080/index.html',
      'ra-workbench://user@app/index.html',
    ]) {
      expect(isAuthorizedDesktopOrigin(denied)).toBe(false);
    }
  });

  it('allows only sanitized clipboard writes from the authorized main frame', () => {
    const authorized = {} as WebContents;
    const foreign = {} as WebContents;

    expect(isDesktopPermissionAllowed({
      authorizedWebContents: authorized,
      webContents: authorized,
      permission: 'clipboard-sanitized-write',
      isMainFrame: true,
      originOrUrl: 'ra-workbench://app/index.html',
    })).toBe(true);

    for (const permission of ['clipboard-read', 'deprecated-sync-clipboard-read', 'media', 'geolocation', 'notifications', 'openExternal']) {
      expect(isDesktopPermissionAllowed({
        authorizedWebContents: authorized,
        webContents: authorized,
        permission,
        isMainFrame: true,
        originOrUrl: 'ra-workbench://app/index.html',
      })).toBe(false);
    }

    expect(isDesktopPermissionAllowed({
      authorizedWebContents: authorized,
      webContents: authorized,
      permission: 'clipboard-sanitized-write',
      isMainFrame: false,
      originOrUrl: 'ra-workbench://app/index.html',
    })).toBe(false);

    expect(isDesktopPermissionAllowed({
      authorizedWebContents: authorized,
      webContents: foreign,
      permission: 'clipboard-sanitized-write',
      isMainFrame: true,
      originOrUrl: 'ra-workbench://app/index.html',
    })).toBe(false);

    expect(isDesktopPermissionAllowed({
      authorizedWebContents: authorized,
      webContents: null,
      permission: 'clipboard-sanitized-write',
      isMainFrame: true,
      originOrUrl: 'ra-workbench://app/index.html',
    })).toBe(false);
  });

  it('wires both permission check and permission request handlers on the window session', () => {
    let checkHandler: ((webContents: WebContents | null, permission: string, requestingOrigin: string, details: PermissionCheckHandlerHandlerDetails) => boolean) | undefined;
    let requestHandler: ((webContents: WebContents, permission: string, callback: (granted: boolean) => void, details: PermissionRequest) => void) | undefined;

    const webContents = {
      session: {
        setPermissionCheckHandler: vi.fn((handler) => {checkHandler = handler;}),
        setPermissionRequestHandler: vi.fn((handler) => {requestHandler = handler;}),
      },
    } as unknown as WebContents;
    const window = {webContents} as unknown as BrowserWindow;

    configureDesktopSessionPermissions(window);

    expect(checkHandler).toBeTypeOf('function');
    expect(requestHandler).toBeTypeOf('function');

    expect(checkHandler?.(webContents, 'clipboard-sanitized-write', 'ra-workbench://app', {
      isMainFrame: true,
      requestingUrl: 'ra-workbench://app/index.html',
    })).toBe(true);
    expect(checkHandler?.(webContents, 'clipboard-sanitized-write', 'ra-workbench://app', {
      isMainFrame: true,
    })).toBe(true);
    expect(checkHandler?.(webContents, 'clipboard-read', 'ra-workbench://app', {
      isMainFrame: true,
      requestingUrl: 'ra-workbench://app/index.html',
    })).toBe(false);

    const grantedCallback = vi.fn();
    requestHandler?.(webContents, 'clipboard-sanitized-write', grantedCallback, {
      isMainFrame: true,
      requestingUrl: 'ra-workbench://app/index.html',
    });
    expect(grantedCallback).toHaveBeenCalledExactlyOnceWith(true);

    const deniedCallback = vi.fn();
    requestHandler?.(webContents, 'notifications', deniedCallback, {
      isMainFrame: true,
      requestingUrl: 'ra-workbench://app/index.html',
    });
    expect(deniedCallback).toHaveBeenCalledExactlyOnceWith(false);
  });
});
