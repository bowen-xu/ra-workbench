// Original agent/resource_management.rs, c54f796. Application settings; selection never modifies global resources.
import {createHash, randomUUID} from 'node:crypto';
import {open, rename, unlink} from 'node:fs/promises';
import {join} from 'node:path';
import {AsyncMutex} from '../storage/synchronization.mts';
import type {AppStore} from '../storage/index.mts';
import type {JsonCredentialStore} from '../ai/credentials.mts';
import type {AgentSessionService} from './service.mts';
import * as skillImport from './skills/import.mts';
import * as mcpConfig from './mcp-config.mts';
import {parseDocumentMut, stringValue} from './config/toml-edit.mts';
import {commandWorker} from './resource-command-worker.mts';
const unavailable = () => new skillImport.SkillImportError('Unavailable');
export const agentScanSkillImport = (store: AppStore, source: skillImport.Source): Promise<skillImport.Preview> => skillImport.scan(store.agentConfigurationDirectory(), source);
export const agentInstallSkillImport = (store: AppStore, importId: string, selections: readonly skillImport.Selection[]): Promise<void> => commandWorker(() => skillImport.install(store.agentConfigurationDirectory(), importId, selections), unavailable);
export const agentRemoveSkill = (store: AppStore, sourceId: string, revision: string): Promise<void> => commandWorker(() => skillImport.remove(store.agentConfigurationDirectory(), sourceId, revision), unavailable);
export const agentCancelSkillImport = (importId: string): Promise<void> => skillImport.cancel(importId);
export async function agentReadMcpConfiguration(store: AppStore): Promise<string> {try {return await mcpConfig.readTextFromRoot(store.agentConfigurationDirectory()) ?? 'schema_version = 1\n';} catch {throw unavailable();}}
export async function agentSaveMcpConfiguration(store: AppStore, sessions: AgentSessionService, text: string, expectedText: string): Promise<void> {await commandWorker(() => saveMcp(store.agentConfigurationDirectory(), text, expectedText), unavailable); await sessions.clearMcpRuntime();}
const writes = new AsyncMutex(undefined);
async function saveMcp(configuration: string, text: string, expectedText: string): Promise<void> {
  if (Buffer.byteLength(text) > 256 * 1024) throw new skillImport.SkillImportError('Invalid');
  await writes.run(async () => {
    let current: string; try {current = await mcpConfig.readTextFromRoot(configuration) ?? 'schema_version = 1\n';} catch {throw unavailable();}
    if (current !== expectedText) throw new skillImport.SkillImportError('Conflict');
    const root = await skillImport.checkedChild(configuration, 'agent'); let document;
    try {document = parseDocumentMut(text);} catch {throw new skillImport.SkillImportError('Invalid');}
    const serversItem = document.getMut('servers');
    if (serversItem !== null) {
      const servers = serversItem.asTableMut(); if (servers === null) throw new skillImport.SkillImportError('Invalid');
      for (const [, item] of servers.entriesMut()) {const table = item.asTableMut(); if (table === null) throw new skillImport.SkillImportError('Invalid'); table.remove('revision'); const hash = createHash('sha256').update(table.toString()).digest('hex'); table.insert('revision', stringValue(hash));}
    }
    text = document.toString(); try {mcpConfig.parse(text);} catch {throw new skillImport.SkillImportError('Invalid');}
    const temporary = join(root, `.mcp-${randomUUID()}.tmp`); let file;
    try {
      try {file = await open(temporary, 'wx', 0o600); await file.writeFile(Buffer.from(text)); await file.sync(); await file.close(); file = undefined; await rename(temporary, join(root, 'mcp.toml')); const directory = await open(root, 'r'); try {await directory.sync();} finally {await directory.close();}} catch {throw unavailable();}
    } finally {await file?.close(); try {await unlink(temporary);} catch (cause) {if ((cause as NodeJS.ErrnoException).code !== 'ENOENT') {/* Original temporary-file drop ignores cleanup errors. */}}}
  });
}
export async function agentSetMcpCredential(credentials: JsonCredentialStore, handle: string, secret: string | null): Promise<void> {try {await credentials.setMcp(handle, secret);} catch {throw unavailable();}}
