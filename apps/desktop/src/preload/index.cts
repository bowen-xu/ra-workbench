import electron = require('electron');
import type {CoreStatus, DesktopBridge} from '../shared/desktop-protocol.js';

const bridge: DesktopBridge = {
  protocolVersion: 1,
  ping: () => electron.ipcRenderer.invoke('desktop:ping'),
  subscribeStatus(listener) {
    const receive = (_event: Electron.IpcRendererEvent, status: CoreStatus) => listener(status);
    electron.ipcRenderer.on('desktop:status', receive);
    electron.ipcRenderer.send('desktop:subscribe');
    let subscribed = true;
    return () => {
      if (!subscribed) return;
      subscribed = false;
      electron.ipcRenderer.removeListener('desktop:status', receive);
      electron.ipcRenderer.send('desktop:unsubscribe');
    };
  },
};

electron.contextBridge.exposeInMainWorld('researchAssistantDesktop', bridge);
