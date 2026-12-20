import electron = require('electron');
import type {DesktopBridge, DesktopEvent, DesktopFileDropEvent, DesktopTrafficLightGeometry} from '../shared/desktop-protocol.js';

const dropListeners = new Set<(event: DesktopFileDropEvent) => void>();
let dragDepth = 0;
function fileDrag(event: DragEvent): void {
  if (!event.isTrusted || (!dragDepth && !event.dataTransfer?.types.includes('Files'))) return;
  event.preventDefault();
  let value: DesktopFileDropEvent;
  const position = {x: event.clientX, y: event.clientY};
  if (event.type === 'dragleave') {
    dragDepth = Math.max(0, dragDepth - 1); if (dragDepth > 0) return; value = {type: 'leave'};
  } else if (event.type === 'dragover') value = {type: 'over', position};
  else {
    if (event.type === 'dragenter') dragDepth++; else dragDepth = 0;
    const paths = [...(event.dataTransfer?.files ?? [])].map(file => electron.webUtils.getPathForFile(file)).filter(Boolean);
    value = {type: event.type === 'drop' ? 'drop' : 'enter', position, paths};
  }
  for (const listener of dropListeners) listener(value);
}
for (const name of ['dragenter', 'dragover', 'dragleave', 'drop']) window.addEventListener(name, event => fileDrag(event as DragEvent));

type OperationChannel = 'desktop:window-hide' | 'desktop:window-show' | 'desktop:window-visible' | 'desktop:window-zoom' | 'desktop:window-traffic-light-geometry'
  | 'desktop:dialog-open' | 'desktop:dialog-save' | 'desktop:dialog-confirm' | 'desktop:clipboard-text'
  | 'desktop:downloads' | 'desktop:path-join' | 'desktop:open-web' | 'desktop:open-path' | 'desktop:reveal' | 'desktop:relaunch'
  | 'desktop:export-svg-pdf';
async function operation(channel: OperationChannel, ...args: readonly unknown[]): Promise<unknown> {
  const reply: unknown = await electron.ipcRenderer.invoke(channel, ...args);
  if (reply !== null && typeof reply === 'object' && 'ok' in reply) {
    if (reply.ok === true && 'value' in reply) return reply.value;
    if (reply.ok === false && 'error' in reply && reply.error !== null && typeof reply.error === 'object'
      && 'code' in reply.error && typeof reply.error.code === 'string' && 'message' in reply.error && typeof reply.error.message === 'string'
      && 'requestId' in reply.error && typeof reply.error.requestId === 'string') {
      throw {code: reply.error.code, message: reply.error.message, requestId: reply.error.requestId};
    }
  }
  throw {code: 'DESKTOP_OPERATION_REPLY_INVALID', message: 'Desktop operation returned an invalid reply'};
}
function textReply(value: unknown): string {
  if (typeof value !== 'string') throw {code: 'DESKTOP_OPERATION_REPLY_INVALID', message: 'Desktop text reply is invalid'}; return value;
}
function booleanReply(value: unknown): boolean {
  if (typeof value !== 'boolean') throw {code: 'DESKTOP_OPERATION_REPLY_INVALID', message: 'Desktop boolean reply is invalid'}; return value;
}

const desktopEventListeners = new Map<string, Set<(value: DesktopEvent) => void>>();
let desktopEventRegistered = false;
const dispatchDesktopEvent = (_event: Electron.IpcRendererEvent, value: DesktopEvent): void => {
  const listeners = desktopEventListeners.get(value.event);
  if (!listeners) return;
  for (const listener of [...listeners]) listener(value);
};

const bridge: DesktopBridge = {
  protocolVersion: 2,
  fileDrop(listener) {dropListeners.add(listener); return () => {dropListeners.delete(listener);};},
  invoke: (command, json) => electron.ipcRenderer.invoke('desktop:invoke', command, json),
  async listen(name, listener) {
    let subscribed = true;
    const receive = (value: DesktopEvent) => {if (subscribed && value.event === name) listener(value);};
    if (!desktopEventRegistered) {
      electron.ipcRenderer.on('desktop:event', dispatchDesktopEvent);
      desktopEventRegistered = true;
    }
    let listeners = desktopEventListeners.get(name);
    if (!listeners) {listeners = new Set(); desktopEventListeners.set(name, listeners);}
    listeners.add(receive);
    let token: unknown;
    try {token = await electron.ipcRenderer.invoke('desktop:listen', name);
      if (typeof token !== 'string') throw {code: 'DESKTOP_LISTEN_REPLY_INVALID', message: 'Desktop subscription reply is invalid'};
    } catch (cause) {
      listeners.delete(receive);
      if (listeners.size === 0) desktopEventListeners.delete(name);
      throw cause;
    }
    return () => {
      if (!subscribed) return;
      subscribed = false;
      const current = desktopEventListeners.get(name);
      if (current) {
        current.delete(receive);
        if (current.size === 0) desktopEventListeners.delete(name);
      }
      electron.ipcRenderer.send('desktop:unlisten', token);
    };
  },
  window: {
    async hide() {await operation('desktop:window-hide');},
    async show() {await operation('desktop:window-show');},
    async isVisible() {return booleanReply(await operation('desktop:window-visible'));},
    async setZoom(factor) {await operation('desktop:window-zoom', factor);},
    async setTrafficLightGeometry(geometry: DesktopTrafficLightGeometry) {await operation('desktop:window-traffic-light-geometry', geometry);},
  },
  platform: {
    dialog: {
      async open(options) {
        const value = await operation('desktop:dialog-open', options);
        if (value === null || typeof value === 'string') return value;
        if (Array.isArray(value) && value.every(item => typeof item === 'string')) return value as string[];
        throw {code: 'DESKTOP_OPERATION_REPLY_INVALID', message: 'Desktop open reply is invalid'};
      },
      async save(options) {const value = await operation('desktop:dialog-save', options); return value === null ? null : textReply(value);},
      async confirm(message) {return booleanReply(await operation('desktop:dialog-confirm', message));},
    },
    clipboard: {async readText() {return textReply(await operation('desktop:clipboard-text'));}},
    paths: {
      async downloads() {return textReply(await operation('desktop:downloads'));},
      async join(parts) {return textReply(await operation('desktop:path-join', parts));},
    },
    opener: {
      async openWeb(url) {await operation('desktop:open-web', url);},
      async openPath(path, application) {await operation('desktop:open-path', path, application);},
      async reveal(paths) {await operation('desktop:reveal', paths);},
    },
    process: {
      async relaunch() {await operation('desktop:relaunch');},
    },
    pdf: {
      async svgToPdf(input) {
        const value = await operation('desktop:export-svg-pdf', input);
        if (value instanceof Uint8Array) return value;
        if (value instanceof ArrayBuffer) return new Uint8Array(value);
        throw {code: 'DESKTOP_OPERATION_REPLY_INVALID', message: 'Desktop PDF export reply is invalid'};
      },
    },
  },
};

electron.contextBridge.exposeInMainWorld('researchAssistantDesktop', bridge);
