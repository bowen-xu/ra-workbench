import { rm } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { executionIdentity, instanceDirectoryName } from '@research-assistant/docling-service/model-resources';
import type { DoclingServiceManager, RunningDoclingService } from '../manager.mts';
import type { DoclingSettings } from '../model.mts';

export async function startOnAppStart(manager: DoclingServiceManager, settings: DoclingSettings): Promise<RunningDoclingService> {
  if (manager.startupAttempted) return manager.requireConnected(settings);
  manager.startupAttempted = true; return startService(manager, settings);
}
export function startService(manager: DoclingServiceManager, settings: DoclingSettings): Promise<RunningDoclingService> {
  manager.startupAttempted = true; return manager.connect(settings, true);
}
export function matchesPreviousInstance(manager: DoclingServiceManager, candidate: string): boolean { return manager.state.lastInstanceId === candidate; }
export function discoveryPath(manager: DoclingServiceManager, base: string): string {
  if (manager.selectedModels) {
    try { return join(manager.serviceDirectory, 'instances', instanceDirectoryName(manager.selectedModels[0]), basename(base)); }
    catch { return base; }
  }
  return base;
}
export function selectedModelIdentity(manager: DoclingServiceManager): string | null {
  if (!manager.selectedModels) return null;
  try { return executionIdentity(manager.selectedModels[0]); }
  catch { return null; }
}
export async function currentConnected(manager: DoclingServiceManager): Promise<RunningDoclingService | null> {
  const state = manager.state;
  if (state.state !== 'connected' || state.manuallyDisconnected || !state.service) return null;
  const service = state.service; const generation = state.generation;
  try {
    if (await manager.modelIdentity() !== service.modelIdentity) return null;
    if (state.generation !== generation || state.service !== service || state.state !== 'connected' || state.manuallyDisconnected) return null;
    return { ...service };
  } catch { return null; }
}
export function leaseFinished(manager: DoclingServiceManager, generation: bigint, failure: string | null, settings: DoclingSettings): void {
  if (manager.session?.generation === generation) manager.session = null;
  const state = manager.state;
  if (state.generation !== generation) return;
  state.service = null; state.activeClientCount = null; state.activeRequestCount = null;
  if (state.manuallyDisconnected || failure === null) { state.state = 'disconnected'; return; }
  state.state = 'reconnecting'; state.lastError = failure;
  void reconnect().catch(cause => manager.setState('disconnected', String(cause)));
  async function reconnect(): Promise<void> {
    for (const waitMs of [500, 1000, 2000]) {
      await delay(waitMs);
      try { await manager.connect(settings, false); return; }
      catch { /* Retry only discovery of the previous UUID; never start a replacement. */ }
    }
  }
}
export function setState(manager: DoclingServiceManager, state: string, lastError: string | null): void {
  manager.state.state = state; manager.state.lastError = lastError;
}
export function updateCounts(manager: DoclingServiceManager, generation: bigint, clients: number | null, requests: number | null): void {
  if (manager.state.generation !== generation || manager.state.state !== 'connected') return;
  if (clients !== null) manager.state.activeClientCount = Math.max(1, clients);
  if (requests !== null) manager.state.activeRequestCount = requests;
}
export function updateInstanceCounts(manager: DoclingServiceManager, instanceId: string, clients: number | null, requests: number | null): void {
  if (manager.state.state !== 'connected' || manager.state.service?.instanceId !== instanceId) return;
  if (clients !== null) manager.state.activeClientCount = Math.max(1, clients);
  if (requests !== null) manager.state.activeRequestCount = requests;
}
export async function clearStaleFiles(manager: DoclingServiceManager): Promise<void> {
  for (const path of [manager.registryPath, manager.tokenPath]) {
    try { await rm(manager.discoveryPath(path)); }
    catch { /* Original best-effort stale discovery cleanup; live records are never cleared here. */ }
  }
}
