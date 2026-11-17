// Original literature_attachments/commands.rs. Finite command fields, with binary read response retained.
import type {CatalogAttachment} from '@research-assistant/workbench-backend-sdk/catalog';
import type {AttachmentRemovalResult, PageText, ReadingPosition} from '@research-assistant/workbench-backend-sdk/attachments';
import {F64BitsV1} from '@research-assistant/workbench-backend-sdk/duplicate-review';
import type {AppStore} from '../../storage/app-store.mts';
import type {LiteratureTraceService} from '../literature-trace/service.mts';
import {attachments} from '../literature-trace/service/attachments.mts';
import {NativeHostError} from '../native/diagnostics.mts';
import {NativeProfile} from '../native/profile.mts';
import type {AttachmentApplication, AttachmentResult} from './index.mts';
export async function attachRuntimePdfPath(store: AppStore, service: LiteratureTraceService, packageKey: string, itemId: string, path: string): Promise<CatalogAttachment> {const result = await attachments(service, store.clone(), packageKey, {kind: 'attach', itemId, path}); if (result.kind !== 'attachment') throw mismatch(); return result.value;}
export async function renameRuntimeLiteratureAttachment(store: AppStore, service: LiteratureTraceService, packageKey: string, itemId: string, attachmentId: string, displayName: string): Promise<void> {done(await attachments(service, store.clone(), packageKey, {kind: 'rename', itemId, attachmentId, displayName}));}
export async function removeRuntimeLiteratureAttachment(store: AppStore, service: LiteratureTraceService, packageKey: string, itemId: string, attachmentId: string): Promise<AttachmentRemovalResult> {const result = await attachments(service, store.clone(), packageKey, {kind: 'remove', itemId, attachmentId}); if (result.kind !== 'removed') throw mismatch(); return result.value;}
export async function readRuntimeAttachment(store: AppStore, service: LiteratureTraceService, packageKey: string, attachmentId: string): Promise<Uint8Array> {const result = await attachments(service, store.clone(), packageKey, {kind: 'read', attachmentId}); if (result.kind !== 'bytes') throw mismatch(); return result.value;}
export async function revealRuntimeAttachmentsInFileManager(app: AttachmentApplication, store: AppStore, service: LiteratureTraceService, packageKey: string, attachmentIds: readonly string[]): Promise<void> {done(await attachments(service, store.clone(), packageKey, {kind: 'reveal', attachmentIds, app}));}
export async function saveRuntimeReadingState(store: AppStore, service: LiteratureTraceService, packageKey: string, itemId: string, attachmentId: string, pageIndex: number, zoom: number, viewStateJson: string | null): Promise<void> {done(await attachments(service, store.clone(), packageKey, {kind: 'saveState', input: {itemId, attachmentId, pageIndex, zoom: F64BitsV1.fromF64(zoom), viewStateJson}}));}
export async function getRuntimeReadingState(store: AppStore, service: LiteratureTraceService, packageKey: string, itemId: string, attachmentId: string): Promise<ReadingPosition | null> {const result = await attachments(service, store.clone(), packageKey, {kind: 'getState', itemId, attachmentId}); if (result.kind !== 'state') throw mismatch(); return result.value;}
export async function runtimeAttachmentIsIndexed(store: AppStore, service: LiteratureTraceService, packageKey: string, attachmentId: string): Promise<boolean> {const result = await attachments(service, store.clone(), packageKey, {kind: 'isIndexed', attachmentId}); if (result.kind !== 'indexed') throw mismatch(); return result.value;}
export async function indexRuntimeAttachmentText(store: AppStore, service: LiteratureTraceService, packageKey: string, itemId: string, attachmentId: string, pages: readonly PageText[]): Promise<void> {done(await attachments(service, store.clone(), packageKey, {kind: 'index', itemId, attachmentId, pages}));}
function done(result: AttachmentResult): void {if (result.kind !== 'done') throw mismatch();}
function mismatch(): NativeHostError {return NativeHostError.forProfile(NativeProfile.NoteTraceDecision, 'plugin_host_response_mismatch', '附件结果与本次调用不匹配。');}
