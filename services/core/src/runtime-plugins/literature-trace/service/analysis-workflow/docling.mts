// Original core/runtime_plugins/literature_trace/service/analysis_workflow/docling.rs, Workbench c54f796.
import {traceError} from '../../service-error.mts';
import type {LiteratureTraceService} from '../../service.mts';
import {analysisWorkflowDecision} from '../analysis-workflow.mts';
import {technical, identified} from './template.mts';
import {DoclingRowInputV1Serde, type DoclingRowInputV1} from '@research-assistant/workbench-backend-sdk/analysis-workflow/docling';
import {encodePayload} from '@research-assistant/workbench-backend-sdk/paper-context-wire';
export * as evidence from './docling/evidence.mts';
function inputError(key: string, code: string) {return technical(traceError(code, 'Docling 提取策略输入准备失败。').package(key));}
export async function projectDoclingEvidenceRow(owner: LiteratureTraceService, key: string, input: DoclingRowInputV1) {
  let encoded; try {encoded = encodePayload(input, DoclingRowInputV1Serde);} catch {throw inputError(key, 'plugin_host_source_input_invalid');}
  let decision, origin; try {[decision, origin] = await analysisWorkflowDecision(owner, key, {kind: 'doclingRow', inputCborBase64: encoded});} catch (cause) {throw technical(cause);}
  if (decision.kind !== 'doclingRow') throw identified('plugin_host_response_mismatch', 'Docling 证据结果种类不匹配。', origin);
  return [decision.decision, origin] as const;
}
