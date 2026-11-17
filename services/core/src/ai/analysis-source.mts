// Original core/ai/analysis_source.rs, Workbench c54f796.
import type {Connection} from '../storage/connection.mts';
import type {AppStore} from '../storage/app-store.mts';
import type {CancellationSignal} from './provider/cancellation.mts';
import type {AnalysisExecution} from './analysis-support.mts';
import type {PaperAnalysisWorkflow, PaperAnalysisStartDraft} from './paper-analysis-contracts.mts';
export interface PaperAnalysisSource {
  start(store: AppStore, execution: AnalysisExecution, draft: PaperAnalysisStartDraft, cancellation: CancellationSignal): Promise<PaperAnalysisWorkflow>;
  workflow(db: Connection, id: string): Promise<PaperAnalysisWorkflow>;
  latest(db: Connection, id: string): Promise<PaperAnalysisWorkflow | null>;
  conversationContext(db: Connection, conversationId: string): Promise<readonly [string, string] | null>;
  interrupt(db: Connection): Promise<void>;
}
