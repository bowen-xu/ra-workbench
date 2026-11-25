import {bindResourceTemplate as bindResourceTemplateImpl} from './service/structured-hbs.mts';
import {structuredHbs as structuredHbsImpl} from './service/structured-hbs.mts';
import {reviewResource as reviewResourceImpl} from './service/structured-hbs.mts';
import {restoreResourceHistory as restoreResourceHistoryImpl} from './service/structured-hbs.mts';
import {validateAnalysisAttemptInput as validateAnalysisAttemptInputImpl} from './service/analysis-workflow/attempt.mts';
import {planAnalysisAttempt as planAnalysisAttemptImpl} from './service/analysis-workflow/attempt.mts';
import {startAnalysisAttempt as startAnalysisAttemptImpl} from './service/analysis-workflow/attempt/admission.mts';
import {prepareAnalysisContext as prepareAnalysisContextImpl} from './service/paper-prepare.mts';
import {preparePortraitSources as preparePortraitSourcesImpl} from './service/paper-prepare.mts';
import {createAnalysisWorkflow as createAnalysisWorkflowImpl} from './service/analysis-workflow/creation.mts';
import {readAnalysisHistory as readAnalysisHistoryImpl} from './service/analysis-history.mts';
import {completeAnalysisOverview as completeAnalysisOverviewImpl} from './service/analysis-workflow/attempt/completion.mts';
import {projectDoclingEvidenceRow as projectDoclingEvidenceRowImpl} from './service/analysis-workflow/docling.mts';
import {failAnalysisAttempt as failAnalysisAttemptImpl} from './service/analysis-workflow/failure.mts';
import {paperConfirmationStage as paperConfirmationStageImpl} from './service/paper-confirmation.mts';
import {annotationOwned as annotationOwnedImpl} from './service/nal-annotation.mts';
import {mutationOwned as mutationOwnedImpl} from './service/nal-mutation.mts';
import {duplicateReviewOwned as duplicateReviewOwnedImpl} from './service/duplicate-review.mts';
// Original literature_trace/service.rs. One accepted-operation and Native instance owner.
import type {SnapshotInput, TraceDecision} from '@research-assistant/workbench-backend-sdk/literature-trace-protocol';
import type {SerdeResult} from '@research-assistant/workbench-backend-sdk/serde';
import {AsyncMutex, AsyncRwLock} from '../../storage/synchronization.mts';
import {ioKind} from '../../agent/process.mts';
import {RuntimePluginError, type RuntimePluginCatalog} from '../index.mts';
import {NativeHostError} from '../native/diagnostics.mts';
import {NativeProfile} from '../native/profile.mts';
import {CleanupGuard, type CleanupFence} from '../native/retirement.mts';
import {NativeHost} from '../native/transport.mts';
import * as package_ from '../native/package.mts';
import {deadline, NativeWaitTimeout, OwnedTask} from '../native/owned-task.mts';
import {writeResource as writeResourceImpl} from './service/structured-hbs.mts';
import {TraceResources} from './data.mts';
import {resolveAnalysisTemplate as resolveAnalysisTemplateImpl} from './service/analysis-workflow/template.mts';
import {traceError} from './service-error.mts';
import {attachments as attachmentsImpl} from './service/attachments.mts';
import {applyImportJobs as applyImportJobsImpl} from './service/import-jobs.mts';
import {startPdfImport as startPdfImportImpl} from './service/pdf-import.mts';
import {analysisWorkflowDecision as analysisWorkflowDecisionImpl} from './service/analysis-workflow.mts';
import {cancelResearchExport as cancelResearchExportImpl} from './service/research-export.mts';
import {captureConcept as captureConceptImpl} from './service/concept-capture.mts';
import {conceptAlgorithmRun as conceptAlgorithmRunImpl} from './service/concept-algorithms.mts';
import {conceptEvolution as conceptEvolutionImpl} from './service/concept-algorithms.mts';
import {conceptIdentity as conceptIdentityImpl} from './service/concept-identity.mts';
import {conceptRetrievalResources as conceptRetrievalResourcesImpl} from './service/concept-retrieval.mts';
import {conceptRetrievalRule as conceptRetrievalRuleImpl} from './service/concept-retrieval.mts';
import {concepts as conceptsImpl} from './service/concepts.mts';
import {contextCatalogResources as contextCatalogResourcesImpl} from './service/context-catalog.mts';
import {derivedViews as derivedViewsImpl} from './service/derived-views.mts';
import {doclingAttachmentPath as doclingAttachmentPathImpl} from './service/attachments.mts';
import {evidenceMatrix as evidenceMatrixImpl} from './service/evidence-matrix.mts';
import {evidenceRead as evidenceReadImpl} from './service/evidence-read.mts';
import {evidenceWrite as evidenceWriteImpl} from './service/evidence-write.mts';
import {listDefinitions as listDefinitionsImpl} from './service/manual-definitions.mts';
import {listKnowledgeRevisions as listKnowledgeRevisionsImpl} from './service/manual-definitions.mts';
import {listRelations as listRelationsImpl} from './service/manual-relations.mts';
import {mergeDuplicateCandidate as mergeDuplicateCandidateImpl} from './service/duplicate-merge.mts';
import {paperContextReadResources as paperContextReadResourcesImpl} from './service/structured-source.mts';
import {paperPrepareStatus as paperPrepareStatusImpl} from './service/paper-preview.mts';
import {persistMatrixTaskEvidence as persistMatrixTaskEvidenceImpl} from './service/analysis-workflow/overview/pages/matrix.mts';
import {persistPageTaskEvidence as persistPageTaskEvidenceImpl} from './service/analysis-workflow/overview/pages.mts';
import {persistSelectionTaskEvidence as persistSelectionTaskEvidenceImpl} from './service/analysis-workflow/overview/pages.mts';
import {portraitEvidence as portraitEvidenceImpl} from './service/analysis-workflow/portrait.mts';
import {preparePaperSubmission as preparePaperSubmissionImpl} from './service/paper-preview.mts';
import {purgeExpiredTrash as purgeExpiredTrashImpl} from './service/trash-cleanup.mts';
import {readContextMetadata as readContextMetadataImpl} from './service/context-metadata.mts';
import {readNalBootstrap as readNalBootstrapImpl} from './service/nal-bootstrap.mts';
import {readPaperTurnSources as readPaperTurnSourcesImpl} from './service/paper-preview.mts';
import {readStructuredSource as readStructuredSourceImpl} from './service/structured-source.mts';
import {readingUnits as readingUnitsImpl} from './service/reading-units.mts';
import {recoverStartupCandidates as recoverStartupCandidatesImpl} from './service/analysis-workflow/recovery.mts';
import {replayPaperSubmission as replayPaperSubmissionImpl} from './service/paper-preview.mts';
import {researchExport as researchExportImpl} from './service/research-export.mts';
import {researchMessages as researchMessagesImpl} from './service/analysis-workflow/research.mts';
import {reviewDuplicates as reviewDuplicatesImpl} from './service/duplicate-review.mts';
import {saveAnalysisCandidate as saveAnalysisCandidateImpl} from './service/analysis-workflow/candidate.mts';
import {saveDefinition as saveDefinitionImpl} from './service/concept-capture.mts';
import {saveRelation as saveRelationImpl} from './service/manual-relations.mts';
import {searchRelationNodes as searchRelationNodesImpl} from './service/manual-relations.mts';
import {semanticIndexRule as semanticIndexRuleImpl} from './service/semantic-index.mts';
import {sharedFoundations as sharedFoundationsImpl} from './service/concept-algorithms.mts';
import {structuredLegacy as structuredLegacyImpl} from './service/reading-evidence.mts';
import {structuredSources as structuredSourcesImpl} from './service/reading-evidence.mts';
import {structuredStartup as structuredStartupImpl} from './service/reading-evidence.mts';
import {suggestionMessages as suggestionMessagesImpl} from './service/analysis-workflow/suggestion.mts';
import {undoMergeOperation as undoMergeOperationImpl} from './service/duplicate-undo.mts';
import {validatePortraitEvidence as validatePortraitEvidenceImpl} from './service/analysis-workflow/portrait.mts';
import {validateResearchEvidence as validateResearchEvidenceImpl} from './service/analysis-workflow/research.mts';
import {writeTextResource as writeTextResourceImpl} from './service/structured-hbs.mts';
import {admitAnalysisOverview as admitAnalysisOverviewImpl} from './service/analysis-workflow/overview/admission.mts';
import {bibliographyCall as bibliographyCallImpl} from './service/bibliography.mts';
import {bibliographyOperation as bibliographyOperationImpl} from './service/bibliography.mts';
import {bibliographyResources as bibliographyResourcesImpl} from './service/bibliography.mts';
import {browserCapture as browserCaptureImpl} from './service/browser-capture.mts';
import {browserCaptureDeclared as browserCaptureDeclaredImpl} from './service/browser-capture.mts';
import {buildAnalysisOverviewTask as buildAnalysisOverviewTaskImpl} from './service/analysis-workflow/overview.mts';
import {decideAnalysisCandidate as decideAnalysisCandidateImpl} from './service/analysis-workflow/review/acceptance.mts';
import {decidePaperConceptItem as decidePaperConceptItemImpl} from './service/analysis-workflow/review/acceptance.mts';
import {decideSuggestionItem as decideSuggestionItemImpl} from './service/analysis-workflow/review/acceptance.mts';
import {latestPortraitRun as latestPortraitRunImpl} from './service/analysis-workflow/portrait.mts';
import {loadDoclingSnapshot as loadDoclingSnapshotImpl} from './service/analysis-workflow/docling/context.mts';
import {paperConfirmation as paperConfirmationImpl} from './service/paper-confirmation/runner.mts';
import {persistAnalysisDoclingEvidence as persistAnalysisDoclingEvidenceImpl} from './service/analysis-workflow/docling/evidence.mts';
import {prepareDoclingContext as prepareDoclingContextImpl} from './service/paper-prepare.mts';
import {preparePaperContext as preparePaperContextImpl} from './service/paper-prepare.mts';
import {preparePaperReadingContext as preparePaperReadingContextImpl} from './service/paper-prepare.mts';
import {previewAnalysisOverview as previewAnalysisOverviewImpl} from './service/analysis-workflow/overview.mts';
import {previewPaperContext as previewPaperContextImpl} from './service/paper-preview.mts';
import {readingHistory as readingHistoryImpl} from './service/reading-history.mts';
import {recordCandidateCitationAssessment as recordCandidateCitationAssessmentImpl} from './service/analysis-workflow/review.mts';
import {renderAnalysisTaskPrompt as renderAnalysisTaskPromptImpl} from './service/analysis-workflow/prompt.mts';
import {renderDoclingOverviewPrompt as renderDoclingOverviewPromptImpl} from './service/analysis-workflow/docling.mts';
import {reviseAnalysisCandidate as reviseAnalysisCandidateImpl} from './service/analysis-workflow/candidate/revision.mts';
import {semanticIndexBackfillIn as semanticIndexBackfillInImpl} from './service/semantic-index-runtime.mts';
export {SourceReadError} from './service/structured-source.mts';
export type {DecidedBibliography} from './service/bibliography.mts';
export type {AttemptFailure} from './service/analysis-workflow/failure.mts';
import {saveCatalog as saveCatalogImpl} from './service/save.mts';
import {listTrashedCatalog as listTrashedCatalogImpl} from './service/catalog.mts';
import {readNalQueries as readNalQueriesImpl} from './service/nal-query.mts';
import {saveNalQueries as saveNalQueriesImpl} from './service/nal-query.mts';
import {ensureNalAnnotation as ensureNalAnnotationImpl} from './service/nal-annotation.mts';
import {mutateNalNetwork as mutateNalNetworkImpl} from './service/nal-mutation.mts';
import {applyMetadata as applyMetadataImpl} from './service/metadata.mts';
import {applyLiteratureLifecycle as applyLiteratureLifecycleImpl} from './service/lifecycle.mts';
import {referenceRecords as referenceRecordsImpl} from './service/reference-records.mts';
import {semanticIndexRequest as semanticIndexRequestImpl} from './service/semantic-index-runtime.mts';
import {startSemanticIndexJob as startSemanticIndexJobImpl} from './service/semantic-index-runtime.mts';
import {reconcileSemanticIndex as reconcileSemanticIndexImpl} from './service/semantic-index-runtime.mts';
import {previewConceptRetrieval as previewConceptRetrievalImpl} from './service/concept-retrieval.mts';
import {readConceptRetrievalTrace as readConceptRetrievalTraceImpl} from './service/concept-retrieval.mts';
import {catalog as readCatalogImpl} from './service/catalog.mts';
type WithoutOwner<Args extends readonly unknown[]> = Args extends readonly [unknown, ...infer Rest] ? Rest : never;

export interface DecidedTrace {readonly decision: TraceDecision; readonly instanceId: string; readonly requestId: string}
/** One original service owner; domain methods delegate directly without deferring admission. */
export class LiteratureTraceService {
  bindResourceTemplate(...args: WithoutOwner<Parameters<typeof bindResourceTemplateImpl>>): ReturnType<typeof bindResourceTemplateImpl> {
    return bindResourceTemplateImpl(this, ...args);
  }
  structuredHbs(...args: WithoutOwner<Parameters<typeof structuredHbsImpl>>): ReturnType<typeof structuredHbsImpl> {
    return structuredHbsImpl(this, ...args);
  }
  reviewResource(...args: WithoutOwner<Parameters<typeof reviewResourceImpl>>): ReturnType<typeof reviewResourceImpl> {
    return reviewResourceImpl(this, ...args);
  }
  restoreResourceHistory(...args: WithoutOwner<Parameters<typeof restoreResourceHistoryImpl>>): ReturnType<typeof restoreResourceHistoryImpl> {
    return restoreResourceHistoryImpl(this, ...args);
  }
  validateAnalysisAttemptInput(...args: WithoutOwner<Parameters<typeof validateAnalysisAttemptInputImpl>>): ReturnType<typeof validateAnalysisAttemptInputImpl> {
    return validateAnalysisAttemptInputImpl(this, ...args);
  }
  planAnalysisAttempt(...args: WithoutOwner<Parameters<typeof planAnalysisAttemptImpl>>): ReturnType<typeof planAnalysisAttemptImpl> {
    return planAnalysisAttemptImpl(this, ...args);
  }
  startAnalysisAttempt(...args: WithoutOwner<Parameters<typeof startAnalysisAttemptImpl>>): ReturnType<typeof startAnalysisAttemptImpl> {
    return startAnalysisAttemptImpl(this, ...args);
  }
  prepareAnalysisContext(...args: WithoutOwner<Parameters<typeof prepareAnalysisContextImpl>>): ReturnType<typeof prepareAnalysisContextImpl> {
    return prepareAnalysisContextImpl(this, ...args);
  }
  preparePortraitSources(...args: WithoutOwner<Parameters<typeof preparePortraitSourcesImpl>>): ReturnType<typeof preparePortraitSourcesImpl> {
    return preparePortraitSourcesImpl(this, ...args);
  }
  createAnalysisWorkflow(...args: WithoutOwner<Parameters<typeof createAnalysisWorkflowImpl>>): ReturnType<typeof createAnalysisWorkflowImpl> {
    return createAnalysisWorkflowImpl(this, ...args);
  }
  readAnalysisHistory(...args: WithoutOwner<Parameters<typeof readAnalysisHistoryImpl>>): ReturnType<typeof readAnalysisHistoryImpl> {
    return readAnalysisHistoryImpl(this, ...args);
  }
  completeAnalysisOverview(...args: WithoutOwner<Parameters<typeof completeAnalysisOverviewImpl>>): ReturnType<typeof completeAnalysisOverviewImpl> {
    return completeAnalysisOverviewImpl(this, ...args);
  }
  projectDoclingEvidenceRow(...args: WithoutOwner<Parameters<typeof projectDoclingEvidenceRowImpl>>): ReturnType<typeof projectDoclingEvidenceRowImpl> {
    return projectDoclingEvidenceRowImpl(this, ...args);
  }
  failAnalysisAttempt(...args: WithoutOwner<Parameters<typeof failAnalysisAttemptImpl>>): ReturnType<typeof failAnalysisAttemptImpl> {
    return failAnalysisAttemptImpl(this, ...args);
  }
  paperConfirmationStage(...args: WithoutOwner<Parameters<typeof paperConfirmationStageImpl>>): ReturnType<typeof paperConfirmationStageImpl> {
    return paperConfirmationStageImpl(this, ...args);
  }
  annotationOwned(...args: WithoutOwner<Parameters<typeof annotationOwnedImpl>>): ReturnType<typeof annotationOwnedImpl> {
    return annotationOwnedImpl(this, ...args);
  }
  mutationOwned(...args: WithoutOwner<Parameters<typeof mutationOwnedImpl>>): ReturnType<typeof mutationOwnedImpl> {
    return mutationOwnedImpl(this, ...args);
  }
  duplicateReviewOwned(...args: WithoutOwner<Parameters<typeof duplicateReviewOwnedImpl>>): ReturnType<typeof duplicateReviewOwnedImpl> {
    return duplicateReviewOwnedImpl(this, ...args);
  }
  /** Passive original cfg(test) notification immediately before owned host admission. */
  admissionObserved: {notifyOne(): void} | undefined;
  readonly hostMutex = new AsyncMutex(undefined);
  host: NativeHost | null = null;
  stopping = false;
  readonly stopped = new AbortController();
  readonly cleanupFailed: CleanupFence = {value: false};
  readonly doiOperations = new AsyncRwLock();
  constructor(readonly catalog: RuntimePluginCatalog) {}
  // Rust allows the catalog field and method to share a name; Node uses an explicit read entry.
  readCatalog(...args: WithoutOwner<Parameters<typeof readCatalogImpl>>): ReturnType<typeof readCatalogImpl> {
    return readCatalogImpl(this, ...args);
  }
  saveCatalog(...args: WithoutOwner<Parameters<typeof saveCatalogImpl>>): ReturnType<typeof saveCatalogImpl> {
    return saveCatalogImpl(this, ...args);
  }
  listTrashedCatalog(...args: WithoutOwner<Parameters<typeof listTrashedCatalogImpl>>): ReturnType<typeof listTrashedCatalogImpl> {
    return listTrashedCatalogImpl(this, ...args);
  }
  readNalQueries(...args: WithoutOwner<Parameters<typeof readNalQueriesImpl>>): ReturnType<typeof readNalQueriesImpl> {
    return readNalQueriesImpl(this, ...args);
  }
  saveNalQueries(...args: WithoutOwner<Parameters<typeof saveNalQueriesImpl>>): ReturnType<typeof saveNalQueriesImpl> {
    return saveNalQueriesImpl(this, ...args);
  }
  ensureNalAnnotation(...args: WithoutOwner<Parameters<typeof ensureNalAnnotationImpl>>): ReturnType<typeof ensureNalAnnotationImpl> {
    return ensureNalAnnotationImpl(this, ...args);
  }
  mutateNalNetwork(...args: WithoutOwner<Parameters<typeof mutateNalNetworkImpl>>): ReturnType<typeof mutateNalNetworkImpl> {
    return mutateNalNetworkImpl(this, ...args);
  }
  applyMetadata(...args: WithoutOwner<Parameters<typeof applyMetadataImpl>>): ReturnType<typeof applyMetadataImpl> {
    return applyMetadataImpl(this, ...args);
  }
  applyLiteratureLifecycle(...args: WithoutOwner<Parameters<typeof applyLiteratureLifecycleImpl>>): ReturnType<typeof applyLiteratureLifecycleImpl> {
    return applyLiteratureLifecycleImpl(this, ...args);
  }
  referenceRecords(...args: WithoutOwner<Parameters<typeof referenceRecordsImpl>>): ReturnType<typeof referenceRecordsImpl> {
    return referenceRecordsImpl(this, ...args);
  }
  semanticIndexRequest(...args: WithoutOwner<Parameters<typeof semanticIndexRequestImpl>>): ReturnType<typeof semanticIndexRequestImpl> {
    return semanticIndexRequestImpl(this, ...args);
  }
  startSemanticIndexJob(...args: WithoutOwner<Parameters<typeof startSemanticIndexJobImpl>>): ReturnType<typeof startSemanticIndexJobImpl> {
    return startSemanticIndexJobImpl(this, ...args);
  }
  reconcileSemanticIndex(...args: WithoutOwner<Parameters<typeof reconcileSemanticIndexImpl>>): ReturnType<typeof reconcileSemanticIndexImpl> {
    return reconcileSemanticIndexImpl(this, ...args);
  }
  previewConceptRetrieval(...args: WithoutOwner<Parameters<typeof previewConceptRetrievalImpl>>): ReturnType<typeof previewConceptRetrievalImpl> {
    return previewConceptRetrievalImpl(this, ...args);
  }
  readConceptRetrievalTrace(...args: WithoutOwner<Parameters<typeof readConceptRetrievalTraceImpl>>): ReturnType<typeof readConceptRetrievalTraceImpl> {
    return readConceptRetrievalTraceImpl(this, ...args);
  }
  resolveAnalysisTemplate(...args: WithoutOwner<Parameters<typeof resolveAnalysisTemplateImpl>>): ReturnType<typeof resolveAnalysisTemplateImpl> {
    return resolveAnalysisTemplateImpl(this, ...args);
  }
  attachments(...args: WithoutOwner<Parameters<typeof attachmentsImpl>>): ReturnType<typeof attachmentsImpl> {
    return attachmentsImpl(this, ...args);
  }
  applyImportJobs(...args: WithoutOwner<Parameters<typeof applyImportJobsImpl>>): ReturnType<typeof applyImportJobsImpl> {
    return applyImportJobsImpl(this, ...args);
  }
  startPdfImport(...args: WithoutOwner<Parameters<typeof startPdfImportImpl>>): ReturnType<typeof startPdfImportImpl> {
    return startPdfImportImpl(this, ...args);
  }
  analysisWorkflowDecision(...args: WithoutOwner<Parameters<typeof analysisWorkflowDecisionImpl>>): ReturnType<typeof analysisWorkflowDecisionImpl> {
    return analysisWorkflowDecisionImpl(this, ...args);
  }
  cancelResearchExport(...args: WithoutOwner<Parameters<typeof cancelResearchExportImpl>>): ReturnType<typeof cancelResearchExportImpl> {
    return cancelResearchExportImpl(this, ...args);
  }
  captureConcept(...args: WithoutOwner<Parameters<typeof captureConceptImpl>>): ReturnType<typeof captureConceptImpl> {
    return captureConceptImpl(this, ...args);
  }
  conceptAlgorithmRun(...args: WithoutOwner<Parameters<typeof conceptAlgorithmRunImpl>>): ReturnType<typeof conceptAlgorithmRunImpl> {
    return conceptAlgorithmRunImpl(this, ...args);
  }
  conceptEvolution(...args: WithoutOwner<Parameters<typeof conceptEvolutionImpl>>): ReturnType<typeof conceptEvolutionImpl> {
    return conceptEvolutionImpl(this, ...args);
  }
  conceptIdentity(...args: WithoutOwner<Parameters<typeof conceptIdentityImpl>>): ReturnType<typeof conceptIdentityImpl> {
    return conceptIdentityImpl(this, ...args);
  }
  conceptRetrievalResources(...args: WithoutOwner<Parameters<typeof conceptRetrievalResourcesImpl>>): ReturnType<typeof conceptRetrievalResourcesImpl> {
    return conceptRetrievalResourcesImpl(this, ...args);
  }
  conceptRetrievalRule(...args: WithoutOwner<Parameters<typeof conceptRetrievalRuleImpl>>): ReturnType<typeof conceptRetrievalRuleImpl> {
    return conceptRetrievalRuleImpl(this, ...args);
  }
  concepts(...args: WithoutOwner<Parameters<typeof conceptsImpl>>): ReturnType<typeof conceptsImpl> {
    return conceptsImpl(this, ...args);
  }
  contextCatalogResources(...args: WithoutOwner<Parameters<typeof contextCatalogResourcesImpl>>): ReturnType<typeof contextCatalogResourcesImpl> {
    return contextCatalogResourcesImpl(this, ...args);
  }
  derivedViews(...args: WithoutOwner<Parameters<typeof derivedViewsImpl>>): ReturnType<typeof derivedViewsImpl> {
    return derivedViewsImpl(this, ...args);
  }
  doclingAttachmentPath(...args: WithoutOwner<Parameters<typeof doclingAttachmentPathImpl>>): ReturnType<typeof doclingAttachmentPathImpl> {
    return doclingAttachmentPathImpl(this, ...args);
  }
  evidenceMatrix(...args: WithoutOwner<Parameters<typeof evidenceMatrixImpl>>): ReturnType<typeof evidenceMatrixImpl> {
    return evidenceMatrixImpl(this, ...args);
  }
  evidenceRead(...args: WithoutOwner<Parameters<typeof evidenceReadImpl>>): ReturnType<typeof evidenceReadImpl> {
    return evidenceReadImpl(this, ...args);
  }
  evidenceWrite(...args: WithoutOwner<Parameters<typeof evidenceWriteImpl>>): ReturnType<typeof evidenceWriteImpl> {
    return evidenceWriteImpl(this, ...args);
  }
  listDefinitions(...args: WithoutOwner<Parameters<typeof listDefinitionsImpl>>): ReturnType<typeof listDefinitionsImpl> {
    return listDefinitionsImpl(this, ...args);
  }
  listKnowledgeRevisions(...args: WithoutOwner<Parameters<typeof listKnowledgeRevisionsImpl>>): ReturnType<typeof listKnowledgeRevisionsImpl> {
    return listKnowledgeRevisionsImpl(this, ...args);
  }
  listRelations(...args: WithoutOwner<Parameters<typeof listRelationsImpl>>): ReturnType<typeof listRelationsImpl> {
    return listRelationsImpl(this, ...args);
  }
  mergeDuplicateCandidate(...args: WithoutOwner<Parameters<typeof mergeDuplicateCandidateImpl>>): ReturnType<typeof mergeDuplicateCandidateImpl> {
    return mergeDuplicateCandidateImpl(this, ...args);
  }
  paperContextReadResources(...args: WithoutOwner<Parameters<typeof paperContextReadResourcesImpl>>): ReturnType<typeof paperContextReadResourcesImpl> {
    return paperContextReadResourcesImpl(this, ...args);
  }
  paperPrepareStatus(...args: WithoutOwner<Parameters<typeof paperPrepareStatusImpl>>): ReturnType<typeof paperPrepareStatusImpl> {
    return paperPrepareStatusImpl(this, ...args);
  }
  persistMatrixTaskEvidence(...args: WithoutOwner<Parameters<typeof persistMatrixTaskEvidenceImpl>>): ReturnType<typeof persistMatrixTaskEvidenceImpl> {
    return persistMatrixTaskEvidenceImpl(this, ...args);
  }
  persistPageTaskEvidence(...args: WithoutOwner<Parameters<typeof persistPageTaskEvidenceImpl>>): ReturnType<typeof persistPageTaskEvidenceImpl> {
    return persistPageTaskEvidenceImpl(this, ...args);
  }
  persistSelectionTaskEvidence(...args: WithoutOwner<Parameters<typeof persistSelectionTaskEvidenceImpl>>): ReturnType<typeof persistSelectionTaskEvidenceImpl> {
    return persistSelectionTaskEvidenceImpl(this, ...args);
  }
  portraitEvidence(...args: WithoutOwner<Parameters<typeof portraitEvidenceImpl>>): ReturnType<typeof portraitEvidenceImpl> {
    return portraitEvidenceImpl(this, ...args);
  }
  preparePaperSubmission(...args: WithoutOwner<Parameters<typeof preparePaperSubmissionImpl>>): ReturnType<typeof preparePaperSubmissionImpl> {
    return preparePaperSubmissionImpl(this, ...args);
  }
  purgeExpiredTrash(...args: WithoutOwner<Parameters<typeof purgeExpiredTrashImpl>>): ReturnType<typeof purgeExpiredTrashImpl> {
    return purgeExpiredTrashImpl(this, ...args);
  }
  readContextMetadata(...args: WithoutOwner<Parameters<typeof readContextMetadataImpl>>): ReturnType<typeof readContextMetadataImpl> {
    return readContextMetadataImpl(this, ...args);
  }
  readNalBootstrap(...args: WithoutOwner<Parameters<typeof readNalBootstrapImpl>>): ReturnType<typeof readNalBootstrapImpl> {
    return readNalBootstrapImpl(this, ...args);
  }
  readPaperTurnSources(...args: WithoutOwner<Parameters<typeof readPaperTurnSourcesImpl>>): ReturnType<typeof readPaperTurnSourcesImpl> {
    return readPaperTurnSourcesImpl(this, ...args);
  }
  readStructuredSource(...args: WithoutOwner<Parameters<typeof readStructuredSourceImpl>>): ReturnType<typeof readStructuredSourceImpl> {
    return readStructuredSourceImpl(this, ...args);
  }
  readingUnits(...args: WithoutOwner<Parameters<typeof readingUnitsImpl>>): ReturnType<typeof readingUnitsImpl> {
    return readingUnitsImpl(this, ...args);
  }
  recoverStartupCandidates(...args: WithoutOwner<Parameters<typeof recoverStartupCandidatesImpl>>): ReturnType<typeof recoverStartupCandidatesImpl> {
    return recoverStartupCandidatesImpl(this, ...args);
  }
  replayPaperSubmission(...args: WithoutOwner<Parameters<typeof replayPaperSubmissionImpl>>): ReturnType<typeof replayPaperSubmissionImpl> {
    return replayPaperSubmissionImpl(this, ...args);
  }
  researchExport(...args: WithoutOwner<Parameters<typeof researchExportImpl>>): ReturnType<typeof researchExportImpl> {
    return researchExportImpl(this, ...args);
  }
  researchMessages(...args: WithoutOwner<Parameters<typeof researchMessagesImpl>>): ReturnType<typeof researchMessagesImpl> {
    return researchMessagesImpl(this, ...args);
  }
  reviewDuplicates(...args: WithoutOwner<Parameters<typeof reviewDuplicatesImpl>>): ReturnType<typeof reviewDuplicatesImpl> {
    return reviewDuplicatesImpl(this, ...args);
  }
  saveAnalysisCandidate(...args: WithoutOwner<Parameters<typeof saveAnalysisCandidateImpl>>): ReturnType<typeof saveAnalysisCandidateImpl> {
    return saveAnalysisCandidateImpl(this, ...args);
  }
  saveDefinition(...args: WithoutOwner<Parameters<typeof saveDefinitionImpl>>): ReturnType<typeof saveDefinitionImpl> {
    return saveDefinitionImpl(this, ...args);
  }
  saveRelation(...args: WithoutOwner<Parameters<typeof saveRelationImpl>>): ReturnType<typeof saveRelationImpl> {
    return saveRelationImpl(this, ...args);
  }
  searchRelationNodes(...args: WithoutOwner<Parameters<typeof searchRelationNodesImpl>>): ReturnType<typeof searchRelationNodesImpl> {
    return searchRelationNodesImpl(this, ...args);
  }
  semanticIndexRule(...args: WithoutOwner<Parameters<typeof semanticIndexRuleImpl>>): ReturnType<typeof semanticIndexRuleImpl> {
    return semanticIndexRuleImpl(this, ...args);
  }
  sharedFoundations(...args: WithoutOwner<Parameters<typeof sharedFoundationsImpl>>): ReturnType<typeof sharedFoundationsImpl> {
    return sharedFoundationsImpl(this, ...args);
  }
  structuredLegacy(...args: WithoutOwner<Parameters<typeof structuredLegacyImpl>>): ReturnType<typeof structuredLegacyImpl> {
    return structuredLegacyImpl(this, ...args);
  }
  structuredSources(...args: WithoutOwner<Parameters<typeof structuredSourcesImpl>>): ReturnType<typeof structuredSourcesImpl> {
    return structuredSourcesImpl(this, ...args);
  }
  structuredStartup(...args: WithoutOwner<Parameters<typeof structuredStartupImpl>>): ReturnType<typeof structuredStartupImpl> {
    return structuredStartupImpl(this, ...args);
  }
  suggestionMessages(...args: WithoutOwner<Parameters<typeof suggestionMessagesImpl>>): ReturnType<typeof suggestionMessagesImpl> {
    return suggestionMessagesImpl(this, ...args);
  }
  undoMergeOperation(...args: WithoutOwner<Parameters<typeof undoMergeOperationImpl>>): ReturnType<typeof undoMergeOperationImpl> {
    return undoMergeOperationImpl(this, ...args);
  }
  validatePortraitEvidence(...args: WithoutOwner<Parameters<typeof validatePortraitEvidenceImpl>>): ReturnType<typeof validatePortraitEvidenceImpl> {
    return validatePortraitEvidenceImpl(this, ...args);
  }
  validateResearchEvidence(...args: WithoutOwner<Parameters<typeof validateResearchEvidenceImpl>>): ReturnType<typeof validateResearchEvidenceImpl> {
    return validateResearchEvidenceImpl(this, ...args);
  }
  writeTextResource(...args: WithoutOwner<Parameters<typeof writeTextResourceImpl>>): ReturnType<typeof writeTextResourceImpl> {
    return writeTextResourceImpl(this, ...args);
  }
  admitAnalysisOverview(...args: WithoutOwner<Parameters<typeof admitAnalysisOverviewImpl>>): ReturnType<typeof admitAnalysisOverviewImpl> {
    return admitAnalysisOverviewImpl(this, ...args);
  }
  bibliographyCall(...args: WithoutOwner<Parameters<typeof bibliographyCallImpl>>): ReturnType<typeof bibliographyCallImpl> {
    return bibliographyCallImpl(this, ...args);
  }
  bibliographyOperation(...args: WithoutOwner<Parameters<typeof bibliographyOperationImpl>>): ReturnType<typeof bibliographyOperationImpl> {
    return bibliographyOperationImpl(this, ...args);
  }
  bibliographyResources(...args: WithoutOwner<Parameters<typeof bibliographyResourcesImpl>>): ReturnType<typeof bibliographyResourcesImpl> {
    return bibliographyResourcesImpl(this, ...args);
  }
  browserCapture(...args: WithoutOwner<Parameters<typeof browserCaptureImpl>>): ReturnType<typeof browserCaptureImpl> {
    return browserCaptureImpl(this, ...args);
  }
  browserCaptureDeclared(...args: WithoutOwner<Parameters<typeof browserCaptureDeclaredImpl>>): ReturnType<typeof browserCaptureDeclaredImpl> {
    return browserCaptureDeclaredImpl(this, ...args);
  }
  buildAnalysisOverviewTask(...args: WithoutOwner<Parameters<typeof buildAnalysisOverviewTaskImpl>>): ReturnType<typeof buildAnalysisOverviewTaskImpl> {
    return buildAnalysisOverviewTaskImpl(this, ...args);
  }
  decideAnalysisCandidate(...args: WithoutOwner<Parameters<typeof decideAnalysisCandidateImpl>>): ReturnType<typeof decideAnalysisCandidateImpl> {
    return decideAnalysisCandidateImpl(this, ...args);
  }
  decidePaperConceptItem(...args: WithoutOwner<Parameters<typeof decidePaperConceptItemImpl>>): ReturnType<typeof decidePaperConceptItemImpl> {
    return decidePaperConceptItemImpl(this, ...args);
  }
  decideSuggestionItem(...args: WithoutOwner<Parameters<typeof decideSuggestionItemImpl>>): ReturnType<typeof decideSuggestionItemImpl> {
    return decideSuggestionItemImpl(this, ...args);
  }
  latestPortraitRun(...args: WithoutOwner<Parameters<typeof latestPortraitRunImpl>>): ReturnType<typeof latestPortraitRunImpl> {
    return latestPortraitRunImpl(this, ...args);
  }
  loadDoclingSnapshot(...args: WithoutOwner<Parameters<typeof loadDoclingSnapshotImpl>>): ReturnType<typeof loadDoclingSnapshotImpl> {
    return loadDoclingSnapshotImpl(this, ...args);
  }
  paperConfirmation(...args: WithoutOwner<Parameters<typeof paperConfirmationImpl>>): ReturnType<typeof paperConfirmationImpl> {
    return paperConfirmationImpl(this, ...args);
  }
  persistAnalysisDoclingEvidence(...args: WithoutOwner<Parameters<typeof persistAnalysisDoclingEvidenceImpl>>): ReturnType<typeof persistAnalysisDoclingEvidenceImpl> {
    return persistAnalysisDoclingEvidenceImpl(this, ...args);
  }
  prepareDoclingContext(...args: WithoutOwner<Parameters<typeof prepareDoclingContextImpl>>): ReturnType<typeof prepareDoclingContextImpl> {
    return prepareDoclingContextImpl(this, ...args);
  }
  preparePaperContext(...args: WithoutOwner<Parameters<typeof preparePaperContextImpl>>): ReturnType<typeof preparePaperContextImpl> {
    return preparePaperContextImpl(this, ...args);
  }
  preparePaperReadingContext(...args: WithoutOwner<Parameters<typeof preparePaperReadingContextImpl>>): ReturnType<typeof preparePaperReadingContextImpl> {
    return preparePaperReadingContextImpl(this, ...args);
  }
  previewAnalysisOverview(...args: WithoutOwner<Parameters<typeof previewAnalysisOverviewImpl>>): ReturnType<typeof previewAnalysisOverviewImpl> {
    return previewAnalysisOverviewImpl(this, ...args);
  }
  previewPaperContext(...args: WithoutOwner<Parameters<typeof previewPaperContextImpl>>): ReturnType<typeof previewPaperContextImpl> {
    return previewPaperContextImpl(this, ...args);
  }
  readingHistory(...args: WithoutOwner<Parameters<typeof readingHistoryImpl>>): ReturnType<typeof readingHistoryImpl> {
    return readingHistoryImpl(this, ...args);
  }
  recordCandidateCitationAssessment(...args: WithoutOwner<Parameters<typeof recordCandidateCitationAssessmentImpl>>): ReturnType<typeof recordCandidateCitationAssessmentImpl> {
    return recordCandidateCitationAssessmentImpl(this, ...args);
  }
  renderAnalysisTaskPrompt(...args: WithoutOwner<Parameters<typeof renderAnalysisTaskPromptImpl>>): ReturnType<typeof renderAnalysisTaskPromptImpl> {
    return renderAnalysisTaskPromptImpl(this, ...args);
  }
  renderDoclingOverviewPrompt(...args: WithoutOwner<Parameters<typeof renderDoclingOverviewPromptImpl>>): ReturnType<typeof renderDoclingOverviewPromptImpl> {
    return renderDoclingOverviewPromptImpl(this, ...args);
  }
  reviseAnalysisCandidate(...args: WithoutOwner<Parameters<typeof reviseAnalysisCandidateImpl>>): ReturnType<typeof reviseAnalysisCandidateImpl> {
    return reviseAnalysisCandidateImpl(this, ...args);
  }
  semanticIndexBackfillIn(...args: WithoutOwner<Parameters<typeof semanticIndexBackfillInImpl>>): ReturnType<typeof semanticIndexBackfillInImpl> {
    return semanticIndexBackfillInImpl(this, ...args);
  }
  static error(code: string, message: string): NativeHostError {return traceError(code, message);}
  available(): void {
    if (this.cleanupFailed.value) throw LiteratureTraceService.error('plugin_host_cleanup_blocked', '旧原生实例或输入未确认收尾；请重启应用后再试。');
    if (this.stopping) throw LiteratureTraceService.error('plugin_host_stopping', '应用正在关闭原生插件。');
  }
  async accept(packageKey: string): Promise<TraceResources> {
    try {this.available();} catch (cause) {throw (cause as NativeHostError).package(packageKey);}
    const task = new OwnedTask(async () => {
      const selected = await package_.accept(this.catalog, packageKey, NativeProfile.NoteTraceDecision);
      try {return await TraceResources.load(this.catalog, selected);} catch (cause) {if (cause instanceof RuntimePluginError) throw LiteratureTraceService.error(cause.code, cause.message).package(packageKey); throw cause;}
    });
    try {return await task.take();} catch (cause) {if (cause instanceof NativeHostError) throw cause; throw LiteratureTraceService.error('plugin_host_accept_failed', '原生插件包核对任务未完成。').package(packageKey);}
  }
  async decide(packageKey: string, input: SnapshotInput, caller?: AbortSignal): Promise<DecidedTrace> {
    try {this.available();} catch (cause) {throw (cause as NativeHostError).package(packageKey);}
    caller?.throwIfAborted();
    if (process.platform === 'win32') throw LiteratureTraceService.error('plugin_host_platform_unsupported', '此平台尚未提供原生插件进程拥有者。').package(packageKey);
    const signal = caller === undefined ? this.stopped.signal : AbortSignal.any([this.stopped.signal, caller]);
    const lock = this.hostMutex.tryAcquire();
    if (lock === null) throw LiteratureTraceService.error('plugin_host_busy', '文献原生实例已有在途请求。').package(packageKey);
    try {
      this.available();
      try {return await this.decideInner(packageKey, input, signal);}
      catch (cause) {
        // Rust Future drop bypassed this service's error/retirement branch.
        // Exchange still joins input cleanup and poisons the same host; only
        // explicit continuation or shutdown may retire that retained instance.
        if (caller?.aborted && !this.stopped.signal.aborted) throw cause;
        const error = this.stopped.signal.aborted ? LiteratureTraceService.error('plugin_host_stopping', '应用正在关闭原生插件。') : cause;
        if (!(error instanceof NativeHostError)) throw error;
        if (this.host !== null && (this.host.isFailed() || this.stopping)) await this.retire(error);
        throw error.package(packageKey);
      }
    } finally {lock.release();}
  }
  private async decideInner(key: string, input: SnapshotInput, signal: AbortSignal): Promise<DecidedTrace> {
    const host = await this.ensureHost(key, signal), decision = await host.decideNoteTrace(input, 60_000, signal), identity = host.requestIdentity();
    if (identity === null) throw host.error('plugin_host_response_mismatch', '文献决定缺少已完成请求的身份。');
    return {decision, instanceId: identity[0], requestId: identity[1]};
  }
  async ensureHost(key: string, signal?: AbortSignal): Promise<NativeHost> {
    if (this.host !== null) {
      if (this.host.packageKey() !== key) throw LiteratureTraceService.error('plugin_host_restart_required', '更换活动原生插件包需要重新启动应用。');
      if (this.host.isFailed()) {
        const error = LiteratureTraceService.error('plugin_host_cancelled', '上次文献决定已取消，旧连接不可复用。');
        await this.retire(error); if (error.cleanupError !== null || error.terminationError !== null) throw error;
      }
    }
    if (this.host === null) {
      const staging = new OwnedTask(async () => {await package_.accept(this.catalog, key, NativeProfile.NoteTraceDecision); return package_.stageFor(this.catalog, key, NativeProfile.NoteTraceDecision);},
        async staged => {try {await staged.inputDirectory?.[Symbol.asyncDispose]();} finally {await staged.directory[Symbol.asyncDispose]();}}, () => {this.cleanupFailed.value = true;});
      try {
        await deadline(10_000, async startupSignal => {
          let staged;
          try {staged = await staging.take(startupSignal);} catch (cause) {if (startupSignal.aborted || cause instanceof NativeHostError) throw cause; throw LiteratureTraceService.error('plugin_host_stage_failed', '原生插件资源准备任务未完成。');}
          this.host = NativeHost.spawnFor(staged, key, NativeProfile.NoteTraceDecision); await this.host.initialize(startupSignal);
        }, signal);
      } catch (cause) {staging.abort(); if (cause instanceof NativeWaitTimeout) throw LiteratureTraceService.error('plugin_host_startup_timeout', '原生插件准备／启动／握手超过10秒；此请求不会自动重放。'); throw cause;}
    }
    if (this.host === null) throw LiteratureTraceService.error('plugin_host_failed', '原生插件实例不可用。'); return this.host;
  }
  private async retire(error: NativeHostError): Promise<void> {
    const host = this.host; if (host === null) return; this.host = null; const cleanup = new CleanupGuard(this.cleanupFailed);
    try {await host.finishFailed(error); cleanup.finish(error);}
    finally {
      try {await host[Symbol.asyncDispose]();}
      catch (cause) {
        this.cleanupFailed.value = true;
        // Rust TempDir Drop cannot replace the request's declared failure.
        // Preserve the physical cleanup fault without exposing a private path.
        if (!(cause instanceof Error && 'code' in cause && 'syscall' in cause)) throw cause;
        error.addCleanup(`原生临时资源清理失败：${ioKind(cause)}`);
      } finally {cleanup[Symbol.dispose]();}
    }
  }
  async finishDomain<T>(result: SerdeResult<T, NativeHostError>): Promise<T> {
    if ('Ok' in result) return result.Ok;
    // A staged payload is part of the native host protocol.  Once its JSON,
    // length, digest or shape is invalid, the host cannot be safely reused:
    // the request may have consumed a malformed response while the process is
    // still alive.  Retire it just like a response/protocol mismatch so a
    // later operation can start from a clean instance instead of inheriting a
    // poisoned host during application startup.
    const invalidHostResponse = result.Err.code === 'plugin_host_response_mismatch'
      || result.Err.code === 'plugin_host_payload_invalid'
      || result.Err.code === 'plugin_host_protocol_invalid';
    if (this.host !== null && (this.host.isFailed() || invalidHostResponse || this.stopping)) await this.retire(result.Err);
    throw result.Err;
  }
  writeResource(...args: WithoutOwner<Parameters<typeof writeResourceImpl>>): ReturnType<typeof writeResourceImpl> {
    return writeResourceImpl(this, ...args);
  }
  /** Physical shutdown proof; JavaScript object references are not operation leases. */
  operationOwnersReleased(): boolean {return this.stopping && this.stopped.signal.aborted && this.host === null && !this.cleanupFailed.value && this.doiOperations.isIdle() && this.hostMutex.isIdle();}
  async shutdown(): Promise<void> {
    this.stopping = true; this.stopped.abort(LiteratureTraceService.error('plugin_host_stopping', '应用正在关闭原生插件。'));
    const operations = await this.doiOperations.write();
    try {
      const slot = await this.hostMutex.acquire();
      try {
        const host = this.host;
        if (host !== null) {
          this.host = null; const cleanup = new CleanupGuard(this.cleanupFailed);
          try {await host.shutdown(); cleanup.finish(null);} catch (cause) {cleanup.finish(cause instanceof NativeHostError ? cause : null); throw cause;}
          finally {cleanup[Symbol.dispose](); await host[Symbol.asyncDispose]();}
        }
      } finally {slot.release();}
      if (this.cleanupFailed.value) {const error = LiteratureTraceService.error('plugin_host_cleanup_blocked', '原生实例或输入未确认收尾；不能报告关闭成功。'); error.addCleanup('先前原生实例或输入清理失败。'); throw error;}
    } finally {operations.release();}
  }
}
