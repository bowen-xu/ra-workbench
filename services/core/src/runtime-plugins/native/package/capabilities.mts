// Original core/runtime_plugins/native/package/capabilities.rs, Workbench c54f796.
import * as sdk from '@research-assistant/workbench-backend-sdk';
import type {Capability} from '../package.wire.mts';
function unique(actual: readonly Capability[]): boolean {return new Set(actual.map(value => value.id)).size === actual.length;}
export function capabilitiesMatch(actual: readonly Capability[], expected: readonly string[], allowAdditional = false): boolean {
  return (allowAdditional ? actual.length >= expected.length : actual.length === expected.length)
    && actual.every(value => value.version === 1)
    && expected.every(id => actual.some(value => value.id === id))
    && unique(actual);
}
export const SOURCE_TRACE_CAPABILITY = sdk.literature_trace_protocol.CAPABILITY_ID;
export function literatureMatches(actual: readonly Capability[], frontend: boolean, allowFormat3Extras = false): boolean {
  const required = [SOURCE_TRACE_CAPABILITY];
  if (frontend) required.push('source.catalog', 'source.citations');
  const allowed = [...required, sdk.catalog.CAPABILITY_ID, sdk.catalog_save.CAPABILITY_ID, sdk.nal_query.CAPABILITY_ID, sdk.nal_bootstrap.CAPABILITY_ID,
    sdk.nal_annotation_prepare.CAPABILITY_ID, sdk.nal_mutation.CAPABILITY_ID, sdk.duplicate_review.CAPABILITY_ID, sdk.duplicate_undo.CAPABILITY_ID,
    sdk.duplicate_merge_prepare.CAPABILITY_ID, sdk.literature_lifecycle.CAPABILITY_ID, sdk.trash_cleanup.CAPABILITY_ID, sdk.metadata.CAPABILITY_ID, sdk.import_jobs.CAPABILITY_ID,
    sdk.doi_metadata.CAPABILITY_ID, sdk.reference_records.CAPABILITY_ID, sdk.evidence_matrix.CAPABILITY_ID, sdk.derived_view.manual.CAPABILITY_ID, sdk.evidence.CAPABILITY_ID,
    sdk.evidence_write.CAPABILITY_ID, sdk.research_export.CAPABILITY_ID, sdk.browser_capture.CAPABILITY_ID, sdk.reading_history.CAPABILITY_ID, sdk.paper_confirmation.wire.CAPABILITY_ID,
    sdk.attachments.CAPABILITY_ID, sdk.pdf_import.CAPABILITY_ID, sdk.concepts.CAPABILITY_ID, sdk.reading_units.CAPABILITY_ID, 'literature.reading-evidence',
    sdk.structured_validation.CAPABILITY_ID, sdk.review_selection.CAPABILITY_ID, sdk.editable_template.CAPABILITY_ID, sdk.paper_context_wire.CAPABILITY_ID,
    sdk.paper_context_preview.CAPABILITY_ID, sdk.paper_context_prepare.CAPABILITY_ID, sdk.context_metadata.CAPABILITY_ID, sdk.analysis_history.CAPABILITY_ID,
    sdk.analysis_workflow.wire.CAPABILITY_ID, sdk.paper_retrieval.CAPABILITY_ID, sdk.concept_retrieval.CAPABILITY_ID, sdk.semantic_index.rules.CAPABILITY_ID];
  const declares = (id: string): boolean => actual.some(value => value.id === id);
  return unique(actual) && actual.every(value => value.version === 1 && (allowFormat3Extras || allowed.includes(value.id))) && required.every(declares)
    && (!declares(sdk.catalog_save.CAPABILITY_ID) || declares(sdk.catalog.CAPABILITY_ID))
    && (!declares(sdk.paper_context_preview.CAPABILITY_ID) || declares(sdk.paper_context_wire.CAPABILITY_ID))
    && (!declares(sdk.paper_context_prepare.CAPABILITY_ID) || declares(sdk.paper_context_wire.CAPABILITY_ID))
    && (!declares(sdk.browser_capture.CAPABILITY_ID) || declares(sdk.catalog_save.CAPABILITY_ID) && declares(sdk.attachments.CAPABILITY_ID))
    && (!declares(sdk.reading_history.CAPABILITY_ID) || declares(sdk.paper_context_prepare.CAPABILITY_ID) && declares(sdk.analysis_history.CAPABILITY_ID))
    && (!declares(sdk.research_export.CAPABILITY_ID) || declares(sdk.analysis_workflow.wire.CAPABILITY_ID))
    && (!declares(sdk.pdf_import.CAPABILITY_ID) || [sdk.attachments.CAPABILITY_ID, sdk.import_jobs.CAPABILITY_ID, sdk.catalog.CAPABILITY_ID, sdk.catalog_save.CAPABILITY_ID].every(declares));
}
