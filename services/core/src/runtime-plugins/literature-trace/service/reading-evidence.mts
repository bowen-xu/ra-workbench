import {traceRuntimeError} from '../service-error.mts';
import {isJsonObject} from '@research-assistant/workbench-backend-sdk/json-wire';
// Original literature_trace/service/reading_evidence.rs, Workbench c54f796.
import {traceError} from '../service-error.mts';
// Core source/legacy operations retain the two selected read-only snapshot statements.
import type {JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import type {SerdeResult} from '@research-assistant/workbench-backend-sdk/serde';
import type {WritingResourceSource} from '../../../agent/writing-resources.mts';
import type {InventoryAnswers} from '../../../agent/context-session/inventory-questions.mts';
import type {ConfigurationStateObservation} from '../../../agent/context-session/configuration.mts';
import {AiCommandError, AiError} from '../../../ai/error.mts';
import type {SharedDatabase} from '../../../data-interface/database.mts';
import {runMut} from '../../../data-interface/guarded-transaction.mts';
import * as structuredResources from '../../../structured-resources.mts';
import type {LegacyImportDraft, Resource, StartupImportDraft, StartupImportResult} from '../../../structured-resources.mts';
import type {RuntimePluginCatalog} from '../../index.mts';
import {NativeHostError} from '../../native/diagnostics.mts';
import {OwnedTask} from '../../native/owned-task.mts';
import * as package_ from '../../native/package.mts';
import {ReadingEvidenceResources} from '../../reading-evidence.mts';
import type {LiteratureTraceService} from '../service.mts';

type Operation = {kind: 'Startup'; draft: StartupImportDraft; writing: WritingResourceSource | null; inventories?: readonly (InventoryAnswers | undefined)[]; observations?: readonly (ConfigurationStateObservation | undefined)[]}
  | {kind: 'Legacy'; draft: LegacyImportDraft}
  | {kind: 'Sources'; id: string};
type Output = {kind: 'Startup'; value: StartupImportResult}
  | {kind: 'Resources'; value: Resource[]}
  | {kind: 'Sources'; value: JsonValue};

export async function structuredStartup(owner: LiteratureTraceService, database: SharedDatabase, key: string | null,
  draft: StartupImportDraft, writing: WritingResourceSource | null, inventories?: readonly (InventoryAnswers | undefined)[],
  observations?: readonly (ConfigurationStateObservation | undefined)[]): Promise<StartupImportResult> {
  const output = await readingOperation(owner, database, key, {
    kind: 'Startup',
    draft,
    writing,
    ...(inventories === undefined ? {} : {inventories}),
    ...(observations === undefined ? {} : {observations}),
  });
  if (output.kind === 'Startup') return output.value;
  throw traceError('plugin_host_response_mismatch', '启动导入结果种类不匹配。');
}

export async function structuredLegacy(owner: LiteratureTraceService, database: SharedDatabase, key: string | null,
  draft: LegacyImportDraft): Promise<Resource[]> {
  const output = await readingOperation(owner, database, key, {kind: 'Legacy', draft});
  if (output.kind === 'Resources') return output.value;
  throw traceError('plugin_host_response_mismatch', '旧资料导入结果种类不匹配。');
}

export async function structuredSources(owner: LiteratureTraceService, database: SharedDatabase, key: string | null,
  id: string): Promise<JsonValue> {
  const output = await readingOperation(owner, database, key, {kind: 'Sources', id});
  if (output.kind === 'Sources') return output.value;
  throw traceError('plugin_host_response_mismatch', '资源来源结果种类不匹配。');
}

async function readingOperation(owner: LiteratureTraceService, database: SharedDatabase, key: string | null,
  operation: Operation): Promise<Output> {
  // Keep the accepted owner alive independently of the calling request's lifetime.
  const task = new OwnedTask(async (): Promise<SerdeResult<Output, NativeHostError>> => {
    try {return {Ok: await readingOwned(owner, database, key, operation)};}
    catch (cause) {if (cause instanceof NativeHostError) return {Err: cause}; throw cause;}
  });
  let result;
  try {result = await task.take();} catch {throw unsettled();}
  if ('Err' in result) throw result.Err;
  return result.Ok;
}

async function readingOwned(owner: LiteratureTraceService, database: SharedDatabase, key: string | null,
  operation: Operation): Promise<Output> {
  owner.available();
  // Provider-absent startup still writes Core templates/contexts and must drain before shutdown.
  const lifetime = await owner.doiOperations.read();
  try {
    owner.available();
    const task = new OwnedTask(async (): Promise<SerdeResult<ReadingEvidenceResources | null, NativeHostError>> => {
      try {return {Ok: await select(owner.catalog, key)};}
      catch (cause) {if (cause instanceof NativeHostError) return {Err: cause}; throw cause;}
    });
    let selection;
    try {selection = await task.take();}
    catch {throw traceError('plugin_host_accept_failed', '冻结来源资源核对任务未完成。');}
    if ('Err' in selection) throw selection.Err;
    const resources = selection.Ok;
    owner.available();
    if (resources === null) {
      if (operation.kind !== 'Startup') throw unavailable();
      return await worker(database, null, operation);
    }
    if (process.platform === 'win32') {
      throw traceError('plugin_host_platform_unsupported', '此平台尚未提供文献宿主。');
    }
    const selected = resources.packageKey(), slot = await owner.hostMutex.acquire();
    try {
      try {owner.available();} catch (cause) {throw (cause as NativeHostError).package(selected);}
      let hostReadyForCore = false, result: SerdeResult<Output, NativeHostError>;
      try {
        const host = await owner.ensureHost(selected);
        hostReadyForCore = true;
        const instance = host.requestIdentity()?.[0] ?? null;
        try {owner.available();} catch (cause) {throw (cause as NativeHostError).package(selected);}
        try {result = {Ok: await worker(database, resources, operation)};}
        catch (cause) {
          const error = cause as NativeHostError;
          // No business Catalog request was sent: initialization is not the identity of this Core SQL operation.
          error.packageKey = selected; error.instanceId = instance; error.requestId = null;
          throw error;
        }
      } catch (cause) {result = {Err: cause as NativeHostError};}
      try {return await owner.finishDomain(result);}
      catch (cause) {
        const error = cause as NativeHostError;
        // Failed-host cleanup may bind its last initialize frame; suppress that request only after readiness.
        if (hostReadyForCore) error.requestId = null;
        throw error.package(selected);
      }
    } finally {slot.release();}
  } finally {lifetime.release();}
}

export async function select(catalog: RuntimePluginCatalog, explicit: string | null): Promise<ReadingEvidenceResources | null> {
  let key: string;
  if (explicit !== null) key = explicit;
  else {
    let listing;
    try {listing = await catalog.discover();}
    catch (cause) {throw traceRuntimeError(cause);}
    const providers = listing.packages.filter(package_ => {
      const manifest = package_.manifest;
      return isJsonObject(manifest) && isJsonObject(manifest.native) && manifest.native.role === 'source';
    });
    if (providers.length === 0) return null;
    if (providers.length !== 1) {
      throw traceError('plugin_host_package_ambiguous', '受控目录存在多个文献插件包，冻结来源未选择提供者。');
    }
    key = providers[0]!.packageKey;
  }
  const accepted = await package_.acceptReadingEvidence(catalog, key);
  try {return await ReadingEvidenceResources.load(catalog, accepted);}
  catch (cause) {throw traceRuntimeError(cause).package(key);}
}

export function unavailable(): NativeHostError {
  const error = AiCommandError.from(new AiError('CapabilityUnavailable', 'native.source.paper_reading_source'));
  return traceError(error.code(), error.message);
}

function coreError(error: structuredResources.Error): NativeHostError {
  const result = traceError(error.commandCode(), error.message);
  if (error.kind === 'Evidence') result.dataError = error.evidence!.data;
  return result;
}

function unsettled(): NativeHostError {
  return traceError('structured_resource_worker_unsettled', '结构化资源操作未能确认结算，禁止自动重放。');
}

async function worker(database: SharedDatabase, resources: ReadingEvidenceResources | null, operation: Operation): Promise<Output> {
  const task = new OwnedTask(async (): Promise<SerdeResult<Output, NativeHostError>> => {
    let guard;
    try {guard = await database.lock();}
    catch {return {Err: traceError('storage_error', '结构化资源存储不可用')};}
    try {
      return await runMut(guard, async db => {
        const wasAutocommit = (!db.inTransaction);
        const source = resources;
        let result: SerdeResult<Output, NativeHostError>;
        try {
          let output: Output;
          switch (operation.kind) {
            case 'Startup': output = {kind: 'Startup', value: await structuredResources.importStartupWithEvidence(source, db, operation.draft, operation.writing, operation.inventories, operation.observations)}; break;
            case 'Legacy':
              if (source === null) throw new structuredResources.Error('Invalid', '来源提供者不可用');
              output = {kind: 'Resources', value: await structuredResources.importLegacyWithEvidence(source, db, operation.draft)}; break;
            case 'Sources':
              if (source === null) throw new structuredResources.Error('Invalid', '来源提供者不可用');
              output = {kind: 'Sources', value: await structuredResources.sourcesWithEvidence(source, db, operation.id)}; break;
          }
          result = {Ok: output};
        } catch (cause) {
          if (!(cause instanceof structuredResources.Error)) throw cause;
          result = {Err: coreError(cause)};
        }
        // Preserve the original owner's physical settlement observation; never create a second transaction controller.
        return {value: result, unknown: wasAutocommit && db.inTransaction};
      });
    } finally {await guard.close();}
  });
  let result;
  try {result = await task.take();} catch {throw unsettled();}
  if ('Err' in result) throw result.Err;
  return result.Ok;
}
