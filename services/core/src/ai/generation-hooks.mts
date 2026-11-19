// Original core/ai/generation_hooks.rs: narrow paper hooks inside Core's shared submission owner.
import type {ContextText, SubmissionInput} from '@research-assistant/agent-core/submission';
import type {UserInput} from '@research-assistant/agent-core/user-input';
import type {AppStore} from '../storage/app-store.mts';
import type {ProviderInput, VisionGenerationResponse} from './generation-support.mts';
export type {PaperTaskPrompt} from '@research-assistant/workbench-backend-sdk/analysis-workflow/prompt';
export type PaperCompletionFuture = Promise<VisionGenerationResponse>;
export interface PreparedPaperWorkflow {
  kind(): string;
  grants(): readonly ContextText[];
  promptText(): string;
  promptUserInput(): readonly UserInput[];
  decorate(input: ProviderInput, submission: SubmissionInput): ProviderInput;
  complete(store: AppStore, conversation: string, request: string, response: VisionGenerationResponse): PaperCompletionFuture;
}
export type PreparePaperSubmission = (store: AppStore, conversation: string, request: string, submission: SubmissionInput | null) => Promise<PreparedPaperWorkflow | null>;
