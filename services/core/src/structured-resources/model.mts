// Original structured_resources/model.rs, Workbench c54f796. Original Core App DTOs; no SDK domain-rule copy.
import type {JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {decodeJsonValue, encodeJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import type {JsonOption} from '@research-assistant/workbench-backend-sdk/binary-serde';
import {defineSerde} from '@research-assistant/workbench-backend-sdk/serde';
export const TEMPLATE_CATALOG_ID = '8bda6f39-8371-4d69-90b8-9f1b1ca8ab01';
export function defaultEditor(): string {return 'human';}

export interface Resource {
  id: string;
  kind: string;
  paperId: (string | null);
  sourceUri: string;
  title: string;
  revision: bigint;
  content: JsonOption;
  reviewBaseline: JsonOption;
  pendingFieldIds: (string)[];
  reviewedFieldIds: (string)[];
  templateRef: (TemplateRef | null);
  draft: (Draft | null);
}
export const ResourceSerde = defineSerde<Resource>({kind:'struct',denyUnknown:true,fields:{
  "id":{shape:{kind:"string"}},
  "kind":{shape:{kind:"string"}},
  "paperId":{shape:{kind:'option',item:{kind:"string"}},skipNone:true},
  "sourceUri":{shape:{kind:"string"}},
  "title":{shape:{kind:"string"}},
  "revision":{shape:{kind:"i64"}},
  "content":{shape:{kind:'jsonOption',binaryTagged:false}},
  "reviewBaseline":{shape:{kind:'jsonOption',binaryTagged:false}},
  "pendingFieldIds":{shape:{kind:'array',item:{kind:"string"}}},
  "reviewedFieldIds":{shape:{kind:'array',item:{kind:"string"}}},
  "templateRef":{shape:{kind:'option',item:{kind:'ref',resolve:()=>TemplateRefSerde.shape}},skipNone:true},
  "draft":{shape:{kind:'option',item:{kind:'ref',resolve:()=>DraftSerde.shape}},skipNone:true},
}});

export interface TemplateRef {
  resourceId: string;
  revision: bigint;
}
export const TemplateRefSerde = defineSerde<TemplateRef>({kind:'struct',denyUnknown:true,fields:{
  "resourceId":{shape:{kind:"string"}},
  "revision":{shape:{kind:"i64"}},
}});

export interface ValidationIssue {
  path: string;
  code: string;
  message: string;
}
export const ValidationIssueSerde = defineSerde<ValidationIssue>({kind:'struct',denyUnknown:true,fields:{
  "path":{shape:{kind:"string"}},
  "code":{shape:{kind:"string"}},
  "message":{shape:{kind:"string"}},
}});

export interface Draft {
  id: string;
  resourceId: string;
  baseRevision: bigint;
  revision: bigint;
  content: string;
  contentHash: string;
  creatorConversationId: (string | null);
  errors: (ValidationIssue)[];
}
export const DraftSerde = defineSerde<Draft>({kind:'struct',denyUnknown:true,fields:{
  "id":{shape:{kind:"string"}},
  "resourceId":{shape:{kind:"string"}},
  "baseRevision":{shape:{kind:"i64"}},
  "revision":{shape:{kind:"i64"}},
  "content":{shape:{kind:"string"}},
  "contentHash":{shape:{kind:"string"}},
  "creatorConversationId":{shape:{kind:'option',item:{kind:"string"}},skipNone:true},
  "errors":{shape:{kind:'array',item:{kind:'ref',resolve:()=>ValidationIssueSerde.shape}}},
}});

export interface WriteDraft {
  resourceId: string;
  expectedRevision: bigint;
  content: string;
  requestId: string;
  conversationId: (string | null);
  expectedDraftRevision: (bigint | null);
  sourceSnapshotId: (string | null);
  submissionId: (string | null);
  editorKind: string;
}
export const WriteDraftSerde = defineSerde<WriteDraft>({kind:'struct',denyUnknown:true,fields:{
  "resourceId":{shape:{kind:"string"}},
  "expectedRevision":{shape:{kind:"i64"}},
  "content":{shape:{kind:"string"}},
  "requestId":{shape:{kind:"string"}},
  "conversationId":{shape:{kind:'option',item:{kind:"string"}}},
  "expectedDraftRevision":{shape:{kind:'option',item:{kind:"i64"}}},
  "sourceSnapshotId":{shape:{kind:'option',item:{kind:"string"}}},
  "submissionId":{shape:{kind:'option',item:{kind:"string"}}},
  "editorKind":{shape:{kind:"string"},default:'human'},
}});

export interface WriteResult {
  status: string;
  resource: Resource;
  draft: (Draft | null);
  errors: (ValidationIssue)[];
  receipt: (Receipt | null);
  validationOrigin: (ValidationOrigin | null);
}
export const WriteResultSerde = defineSerde<WriteResult>({kind:'struct',denyUnknown:true,fields:{
  "status":{shape:{kind:"string"}},
  "resource":{shape:{kind:'ref',resolve:()=>ResourceSerde.shape}},
  "draft":{shape:{kind:'option',item:{kind:'ref',resolve:()=>DraftSerde.shape}},skipNone:true},
  "errors":{shape:{kind:'array',item:{kind:'ref',resolve:()=>ValidationIssueSerde.shape}}},
  "receipt":{shape:{kind:'option',item:{kind:'ref',resolve:()=>ReceiptSerde.shape}},skipNone:true},
  "validationOrigin":{shape:{kind:'option',item:{kind:'ref',resolve:()=>ValidationOriginSerde.shape}},skipNone:true},
}});

export interface ValidationOrigin {
  requestId: string;
  packageKey: string;
  instanceId: string;
  nativeRequestId: string;
}
export const ValidationOriginSerde = defineSerde<ValidationOrigin>({kind:'struct',denyUnknown:true,fields:{
  "requestId":{shape:{kind:"string"}},
  "packageKey":{shape:{kind:"string"}},
  "instanceId":{shape:{kind:"string"}},
  "nativeRequestId":{shape:{kind:"string"}},
}});

export interface Receipt {
  requestId: string;
  resourceId: string;
  revision: bigint;
  contentHash: string;
}
export const ReceiptSerde = defineSerde<Receipt>({kind:'struct',denyUnknown:true,fields:{
  "requestId":{shape:{kind:"string"}},
  "resourceId":{shape:{kind:"string"}},
  "revision":{shape:{kind:"i64"}},
  "contentHash":{shape:{kind:"string"}},
}});

export interface TextEdit {
  oldText: string;
  newText: string;
}
export const TextEditSerde = defineSerde<TextEdit>({kind:'struct',denyUnknown:true,fields:{
  "oldText":{shape:{kind:"string"}},
  "newText":{shape:{kind:"string"}},
}});

export interface PatchDraft {
  resourceId: string;
  draftId: string;
  expectedRevision: bigint;
  expectedDraftRevision: bigint;
  requestId: string;
  edits: (TextEdit)[];
  conversationId: (string | null);
  submissionId: (string | null);
}
export const PatchDraftSerde = defineSerde<PatchDraft>({kind:'struct',denyUnknown:true,fields:{
  "resourceId":{shape:{kind:"string"}},
  "draftId":{shape:{kind:"string"}},
  "expectedRevision":{shape:{kind:"i64"}},
  "expectedDraftRevision":{shape:{kind:"i64"}},
  "requestId":{shape:{kind:"string"}},
  "edits":{shape:{kind:'array',item:{kind:'ref',resolve:()=>TextEditSerde.shape}}},
  "conversationId":{shape:{kind:'option',item:{kind:"string"}}},
  "submissionId":{shape:{kind:'option',item:{kind:"string"}}},
}});

export interface ReviewDraft {
  resourceId: string;
  expectedRevision: bigint;
  requestId: string;
  action: string;
  fieldIds: ((string)[] | null);
  scope: (string | null);
}
export const ReviewDraftSerde = defineSerde<ReviewDraft>({kind:'struct',denyUnknown:true,fields:{
  "resourceId":{shape:{kind:"string"}},
  "expectedRevision":{shape:{kind:"i64"}},
  "requestId":{shape:{kind:"string"}},
  "action":{shape:{kind:"string"}},
  "fieldIds":{shape:{kind:'option',item:{kind:'array',item:{kind:"string"}}}},
  "scope":{shape:{kind:'option',item:{kind:"string"}}},
}});

export interface HistoryDraft {
  resourceId: string;
  expectedRevision: bigint;
  operationRevision: bigint;
  direction: string;
  requestId: string;
}
export const HistoryDraftSerde = defineSerde<HistoryDraft>({kind:'struct',denyUnknown:true,fields:{
  "resourceId":{shape:{kind:"string"}},
  "expectedRevision":{shape:{kind:"i64"}},
  "operationRevision":{shape:{kind:"i64"}},
  "direction":{shape:{kind:"string"}},
  "requestId":{shape:{kind:"string"}},
}});

export interface AdoptionDraft {
  paperId: string;
  templateId: string;
  templateRevision: bigint;
  expectedRevision: bigint;
  confirmed: boolean;
  requestId: string;
}
export const AdoptionDraftSerde = defineSerde<AdoptionDraft>({kind:'struct',denyUnknown:true,fields:{
  "paperId":{shape:{kind:"string"}},
  "templateId":{shape:{kind:"string"}},
  "templateRevision":{shape:{kind:"i64"}},
  "expectedRevision":{shape:{kind:"i64"}},
  "confirmed":{shape:{kind:"bool"}},
  "requestId":{shape:{kind:"string"}},
}});

export interface LegacyImportDraft {
  requestId: string;
  catalog: JsonOption;
  paperId: (string | null);
  presentation: (LegacyPresentation | null);
}
export const LegacyImportDraftSerde = defineSerde<LegacyImportDraft>({kind:'struct',denyUnknown:true,fields:{
  "requestId":{shape:{kind:"string"}},
  "catalog":{shape:{kind:'jsonOption',binaryTagged:false}},
  "paperId":{shape:{kind:'option',item:{kind:"string"}}},
  "presentation":{shape:{kind:'option',item:{kind:'ref',resolve:()=>LegacyPresentationSerde.shape}}},
}});

export interface LegacyPresentation {
  fields: (LegacyField)[];
  hiddenUnitIds: (string)[];
}
export const LegacyPresentationSerde = defineSerde<LegacyPresentation>({kind:'struct',denyUnknown:true,fields:{
  "fields":{shape:{kind:'array',item:{kind:'ref',resolve:()=>LegacyFieldSerde.shape}}},
  "hiddenUnitIds":{shape:{kind:'array',item:{kind:"string"}}},
}});

export interface LegacyField {
  candidateId: string;
  fieldId: string;
}
export const LegacyFieldSerde = defineSerde<LegacyField>({kind:'struct',denyUnknown:true,fields:{
  "candidateId":{shape:{kind:"string"}},
  "fieldId":{shape:{kind:"string"}},
}});

export interface ReadResult {
  resource: Resource;
  text: string;
  draft: (Draft | null);
}
export const ReadResultSerde = defineSerde<ReadResult>({kind:'struct',denyUnknown:true,fields:{
  "resource":{shape:{kind:'ref',resolve:()=>ResourceSerde.shape}},
  "text":{shape:{kind:"string"}},
  "draft":{shape:{kind:'option',item:{kind:'ref',resolve:()=>DraftSerde.shape}}},
}});

export interface StartupImportDraft {
  catalog: JsonOption;
  presentations: (StartupPresentation)[];
  contexts: (StartupContext)[];
}
export const StartupImportDraftSerde = defineSerde<StartupImportDraft>({kind:'struct',denyUnknown:true,fields:{
  "catalog":{shape:{kind:'jsonOption',binaryTagged:false}},
  "presentations":{shape:{kind:'array',item:{kind:'ref',resolve:()=>StartupPresentationSerde.shape}},default:[]},
  "contexts":{shape:{kind:'array',item:{kind:'ref',resolve:()=>StartupContextSerde.shape}},default:[]},
}});

export interface StartupPresentation {
  paperId: string;
  presentation: LegacyPresentation;
}
export const StartupPresentationSerde = defineSerde<StartupPresentation>({kind:'struct',denyUnknown:true,fields:{
  "paperId":{shape:{kind:"string"}},
  "presentation":{shape:{kind:'ref',resolve:()=>LegacyPresentationSerde.shape}},
}});

export interface StartupContext {
  conversationId: string;
  state: JsonValue;
}
export const StartupContextSerde = defineSerde<StartupContext>({kind:'struct',denyUnknown:true,fields:{
  "conversationId":{shape:{kind:"uuid"}},
  "state":{shape:{kind:"json"}},
}});

export interface StartupImportResult {
  paperIds: (string)[];
  importedPaperCount: bigint;
  importedTemplateCount: bigint;
  importedContextCount: bigint;
  deferredPaperIds: (string)[];
  deferredContextIds: (string)[];
}
const StartupImportResultBase = defineSerde<StartupImportResult>({kind:'struct',denyUnknown:true,fields:{
  "paperIds":{shape:{kind:'array',item:{kind:"string"}}},
  "importedPaperCount":{shape:{kind:"usize"}},
  "importedTemplateCount":{shape:{kind:"usize"}},
  "importedContextCount":{shape:{kind:"usize"}},
  "deferredPaperIds":{shape:{kind:'array',item:{kind:"string"}},default:[]},
  "deferredContextIds":{shape:{kind:'array',item:{kind:"uuid"}},default:[]},
}});

export const StartupImportResultSerde = {...StartupImportResultBase, encode(value: StartupImportResult): Uint8Array {const wire = decodeJsonValue(StartupImportResultBase.encode(value)) as Record<string, JsonValue>; if (value.deferredPaperIds.length === 0) delete wire.deferredPaperIds; if (value.deferredContextIds.length === 0) delete wire.deferredContextIds; return encodeJsonValue(wire);}};
