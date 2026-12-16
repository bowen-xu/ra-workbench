import type { AppStore } from '../storage/app-store.mts';
import { StorageError } from '../storage/error.mts';
import { DoclingCommandError, DoclingError } from './error.mts';
import type { DoclingServiceManager } from './manager.mts';
import type { DoclingSettingsDraft } from './model.mts';
import * as repository from './repository.mts';
import { readPage } from './overlay-repository.mts';
import * as tasks from './tasks.mts';

async function command<Value>(action: () => Promise<Value>): Promise<Value> {
  try { return await action(); }
  catch (cause) {
    if (cause instanceof DoclingCommandError) throw cause;
    if (cause instanceof DoclingError) throw new DoclingCommandError(cause);
    if (cause instanceof StorageError) throw new DoclingCommandError(new DoclingError('Storage', cause.message, { cause }));
    throw cause;
  }
}
async function withConnection<Value>(store: AppStore, action: (db: Awaited<ReturnType<AppStore['connection']>>['raw']) => Promise<Value>): Promise<Value> {
  const guard = await store.connection(); try { return await action(guard.raw); } finally { await guard.close(); }
}
export function getDoclingModelStorage(manager: DoclingServiceManager) {
  return command(async () => {
    const [report, pageCacheBytes] = await Promise.all([
      manager.modelResources().storageReport(),
      manager.pageCacheBytes(),
    ]);
    return { ...report, pageCacheBytes };
  });
}
export function deleteDoclingModels(manager: DoclingServiceManager) {
  return command(async () => {
    const report = await manager.deleteModels();
    const pageCacheBytes = await manager.pageCacheBytes();
    return { ...report, pageCacheBytes };
  });
}
export function getDoclingModelStatus(manager: DoclingServiceManager) { return manager.modelResources().status(); }
export function checkDoclingModelUpdate(store: AppStore, manager: DoclingServiceManager) {
  return command(async () => { const settings = await withConnection(store, repository.getSettings); return manager.modelResources().check(settings.modelManifestUrl); });
}
export function downloadDoclingModels(store: AppStore, manager: DoclingServiceManager) {
  return command(async () => { const settings = await withConnection(store, repository.getSettings); return manager.modelResources().install(settings.modelManifestUrl); });
}
export function getDoclingSettings(store: AppStore) { return command(() => withConnection(store, repository.getSettings)); }
export function saveDoclingSettings(store: AppStore, manager: DoclingServiceManager, draft: DoclingSettingsDraft) {
  return command(async () => {
    const settings = await withConnection(store, connection => repository.saveSettings(connection, draft));
    if (!settings.enabled) await manager.disconnect(); return settings;
  });
}
export function getDoclingServiceStatus(manager: DoclingServiceManager) { return command(() => manager.refreshedStatus()); }
export function pingDoclingService(manager: DoclingServiceManager) { return command(() => manager.ping()); }
export function connectDoclingService(store: AppStore, manager: DoclingServiceManager) {
  return command(async () => { const settings = await withConnection(store, repository.getSettings); await manager.startService(settings); return manager.refreshedStatus(); });
}
export function disconnectDoclingService(manager: DoclingServiceManager) { return command(async () => { await manager.disconnect(); return manager.status(); }); }
export function parseAttachmentWithDocling(store: AppStore, itemId: string, attachmentId: string, force?: boolean | null) {
  return command(async () => {
    const preparation = store.doclingPreparation(); if (!preparation) throw new DoclingError('Disconnected');
    return preparation.prepare(store, itemId, attachmentId, force ?? false);
  });
}
export function listDoclingParseRuns(store: AppStore, itemId: string) { return command(() => store.query(connection => repository.listParseRuns(connection, itemId))); }
export function getDoclingParseRun(store: AppStore, runId: string) { return command(() => store.query(connection => repository.getParseRun(connection, runId))); }
export function getDoclingPageOverlay(store: AppStore, attachmentId: string, pageIndex: number, parseRunId?: string | null) {
  return command(() => store.query(connection => readPage(connection, attachmentId, pageIndex, parseRunId)));
}
export function startDoclingParseTask(store: AppStore, itemId: string, attachmentId: string, force?: boolean | null) {
  return command(async () => tasks.start(store, itemId, attachmentId, force ?? false));
}
export function getDoclingParseTask(store: AppStore, taskId: string) { return command(async () => tasks.status(store, taskId, false)); }
export function cancelDoclingParseTask(store: AppStore, taskId: string) { return command(async () => tasks.status(store, taskId, true)); }
