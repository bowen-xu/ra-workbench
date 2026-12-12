import type {BrowserWindow, PermissionCheckHandlerHandlerDetails, PermissionRequest, WebContents} from 'electron';

const DESKTOP_APP_PROTOCOL = 'ra-workbench:';
const DESKTOP_APP_HOSTNAME = 'app';

export function isAuthorizedDesktopOrigin(candidate: string | undefined): boolean {
  if (!candidate) return false;
  try {
    const url = new URL(candidate);
    return url.protocol === DESKTOP_APP_PROTOCOL
      && url.hostname === DESKTOP_APP_HOSTNAME
      && url.port === ''
      && url.username === ''
      && url.password === '';
  } catch {
    return false;
  }
}

export function isDesktopPermissionAllowed(input: {
  readonly authorizedWebContents: WebContents;
  readonly webContents: WebContents | null;
  readonly permission: string;
  readonly isMainFrame: boolean;
  readonly originOrUrl: string | undefined;
}): boolean {
  if (input.permission !== 'clipboard-sanitized-write') return false;
  if (input.webContents !== input.authorizedWebContents) return false;
  if (!input.isMainFrame) return false;
  return isAuthorizedDesktopOrigin(input.originOrUrl);
}

/** Deny-by-default session permissions for the desktop window. Only sanitized
 * clipboard writes from the authorized app main frame are permitted so standard
 * Web `navigator.clipboard.writeText` / `write` calls succeed without opening
 * clipboard reads or other host permissions. */
export function configureDesktopSessionPermissions(window: BrowserWindow): void {
  const authorized = window.webContents;
  const {session} = authorized;
  session.setPermissionCheckHandler((webContents, permission, requestingOrigin, details: PermissionCheckHandlerHandlerDetails) =>
    isDesktopPermissionAllowed({
      authorizedWebContents: authorized,
      webContents,
      permission,
      isMainFrame: details.isMainFrame,
      originOrUrl: details.requestingUrl || requestingOrigin || details.securityOrigin,
    }),
  );
  session.setPermissionRequestHandler((webContents, permission, callback, details: PermissionRequest) => {
    callback(isDesktopPermissionAllowed({
      authorizedWebContents: authorized,
      webContents,
      permission,
      isMainFrame: details.isMainFrame,
      originOrUrl: details.requestingUrl,
    }));
  });
}
