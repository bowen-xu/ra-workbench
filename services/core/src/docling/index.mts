import type { AppStore } from '../storage/app-store.mts';
import type { DoclingServiceManager } from './manager.mts';
import type { DoclingSettings } from './model.mts';
import { getSettings } from './repository.mts';
export * from './commands.mts';
export { DoclingServiceManager } from './manager.mts';
export { DoclingPreparation } from './preparation.mts';

export function scheduleStartupService(store: AppStore, manager: DoclingServiceManager,
  report: (message: string) => void = message => console.error(message)): void {
  void start().catch(cause => report(`Docling 后端自动启动失败：${String(cause)}`));
  async function start(): Promise<void> {
    const guard = await store.connection();
    let settings: DoclingSettings;
    try { settings = await getSettings(guard.raw); }
    catch (cause) { report(`Docling 后端自动启动配置读取失败：${String(cause)}`); return; }
    finally { await guard.close(); }
    if (shouldStartOnAppStart(settings)) await manager.startOnAppStart(settings);
  }
}
export function shouldStartOnAppStart(settings: DoclingSettings): boolean { return settings.enabled; }
