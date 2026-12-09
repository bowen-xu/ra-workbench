// Original core/ai/analysis_source.rs (retained context & startup interrupt boundary).
import type {Connection} from '../storage/connection.mts';
export interface PaperAnalysisSource {
  conversationContext(db: Connection, conversationId: string): Promise<readonly [string, string] | null>;
  interrupt(db: Connection): Promise<void>;
}
