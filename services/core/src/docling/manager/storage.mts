import { readFile, readdir } from 'node:fs/promises';
import type {Dirent} from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { DoclingError } from '../error.mts';
import { processIsAlive } from '../launcher.mts';
import type { DoclingServiceManager } from '../manager.mts';
import type { ModelStorageReport } from '../models/storage.mts';
import { readRegistry, validateRegistry } from '../protocol.mts';

export async function deleteModels(manager: DoclingServiceManager): Promise<ModelStorageReport> {
  const connect = await manager.connectLock.acquire();
  try {
    const download = await manager.models.beginRemoval();
    try {
      await manager.disconnect();
      let entries: Dirent[];
      try { entries = await readdir(join(manager.serviceDirectory, 'instances'), { withFileTypes: true }); }
      catch (cause) { if (cause && typeof cause === 'object' && 'code' in cause && cause.code === 'ENOENT') entries = []; else throw cause; }
      for (const entry of entries) {
        if (!entry.isDirectory() || !/^[A-Fa-f0-9]{64}$/.test(entry.name)) continue;
        const directory = join(manager.serviceDirectory, 'instances', entry.name);
        const record = await readRegistry(join(directory, 'docling-service.json'));
        if (!record || !processIsAlive(record.pid)) continue;
        validateRegistry(record);
        const token = (await readFile(join(directory, 'docling-service.token'), 'utf8')).trim();
        const response = await fetch(`${record.httpBaseUrl}/local-service/v1/shutdown-idle`, {
          method: 'POST', headers: { 'X-Api-Key': token }, signal: AbortSignal.timeout(3000),
        });
        if (response.status === 409) throw new DoclingError('Models', '其他客户端或解析任务正在使用模型，未删除任何模型');
        if (!response.ok) throw new DoclingError('Request', `HTTP ${response.status}`);
      }
      // Native sessions release their shared usage lock after graceful shutdown.
      // A concurrently arriving client remains protected by that shared lock.
      for (let attempt = 0; attempt < 40; attempt += 1) {
        try { const report = await manager.models.removeModels(); manager.selectedModels = null; return report; }
        catch (cause) { if (cause instanceof DoclingError && cause.kind === 'Models' && attempt < 39) await delay(100); else throw cause; }
      }
      throw new Error('model removal retry invariant');
    } finally { await download.close(); }
  } finally { connect.release(); }
}
