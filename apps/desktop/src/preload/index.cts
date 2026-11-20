import electron = require('electron');
import type {DesktopBridge, DesktopEvent} from '../shared/desktop-protocol.js';

async function windowOperation(channel: 'desktop:window-hide' | 'desktop:window-visible' | 'desktop:window-zoom', ...args: readonly unknown[]): Promise<unknown> {
  const reply: unknown = await electron.ipcRenderer.invoke(channel, ...args);
  if (reply !== null && typeof reply === 'object' && 'ok' in reply) {
    if (reply.ok === true && 'value' in reply) return reply.value;
    if (reply.ok === false && 'error' in reply && reply.error !== null && typeof reply.error === 'object'
      && 'code' in reply.error && typeof reply.error.code === 'string' && 'message' in reply.error && typeof reply.error.message === 'string'
      && 'requestId' in reply.error && typeof reply.error.requestId === 'string') {
      throw {code: reply.error.code, message: reply.error.message, requestId: reply.error.requestId};
    }
  }
  throw {code: 'DESKTOP_WINDOW_REPLY_INVALID', message: 'Desktop window operation returned an invalid reply'};
}

const bridge: DesktopBridge = {
  protocolVersion: 2,
  invoke: (command, json) => electron.ipcRenderer.invoke('desktop:invoke', command, json),
  async listen(name, listener) {
    let subscribed = true;
    const receive = (_event: Electron.IpcRendererEvent, value: DesktopEvent) => {if (subscribed && value.event === name) listener(value);};
    electron.ipcRenderer.on('desktop:event', receive);
    let token: unknown;
    try {token = await electron.ipcRenderer.invoke('desktop:listen', name);
      if (typeof token !== 'string') throw {code: 'DESKTOP_LISTEN_REPLY_INVALID', message: 'Desktop subscription reply is invalid'};
    } catch (cause) {electron.ipcRenderer.removeListener('desktop:event', receive); throw cause;}
    return () => {
      if (!subscribed) return;
      subscribed = false;
      electron.ipcRenderer.removeListener('desktop:event', receive);
      electron.ipcRenderer.send('desktop:unlisten', token);
    };
  },
  window: {
    async hide() {await windowOperation('desktop:window-hide');},
    async isVisible() {const value = await windowOperation('desktop:window-visible'); if (typeof value !== 'boolean') throw {code: 'DESKTOP_WINDOW_REPLY_INVALID', message: 'Desktop visibility reply is invalid'}; return value;},
    async setZoom(factor) {await windowOperation('desktop:window-zoom', factor);},
  },
};

electron.contextBridge.exposeInMainWorld('researchAssistantDesktop', bridge);
