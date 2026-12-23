import type { ReactNode } from "react";
import type { LlmModelSelection } from "@research-assistant/core/ai";
import type { AgentUserInput, AgentResourceScope, AgentChildTaskSummary, AgentTaskKind } from "@research-assistant/core/agent";
import type { AgentConversationGoalHistoryRecord, AgentWebAccessPolicy, ConversationWebAccessMode, PluginToolApprovalGateway, PluginToolApprovalRequest } from "../../../public/agent";
import type { BubbledSystemDocumentApproval } from "../../../public/settings";
import type { ReadMessageData } from "../../../public/agentPresentation/AgentMessageData";
import type { AgentComposerDraftAccess } from "../../../public/agentSubmission/useAgentComposerInput";
import type { AgentCommandGateway } from "../../../public/agentSubmission/agentCommandGateway";
import type { AgentCommandExecution } from "../../../public/agentSubmission/useAgentCommandExecution";
import type { AgentModelGateway } from "../../../public/agentPresentation/AgentModelControl";
import type { AgentResourceGateways } from "../../../public/agentContext/agentResourceGateways";
import type { AgentMessageSearchTarget } from "../../../public/agentPresentation/useMessageSearchTarget";
import type { AgentContextScope, AgentContextUsage } from "./AgentContextControl";
import type { AgentMessageView } from "./AgentMessageView";
import type { AgentSizePreset } from "./useAgentSize";

export interface AgentSubmitOptions {
  readonly userInput?: readonly AgentUserInput[];
  readonly contextScope: AgentContextScope;
  readonly goalMode?: boolean;
  readonly replaceGoal?: boolean;
  readonly modelSelection?: LlmModelSelection;
  readonly includeSourceRetrieval?: boolean;
  readonly webAccessMode?: ConversationWebAccessMode;
}

export interface AgentPanelProps {
  readonly approvalConversationId?: string;
  readonly pluginToolApprovalGateway?: PluginToolApprovalGateway;
  readonly conversationBootstrap?: {
    readonly skipInitialFetch: boolean;
    readonly webAccessPolicy?: AgentWebAccessPolicy | null;
    readonly pendingPluginToolApprovals?: readonly PluginToolApprovalRequest[] | undefined;
    readonly pendingSystemDocumentApprovals?: readonly BubbledSystemDocumentApproval[] | undefined;
  } | undefined;
  /** True when approvalConversationId is a client-generated ID not yet persisted in SQLite. */
  readonly conversationPending?: boolean;
  /** Independent hosts own context selection outside the writing composer. */
  readonly independentContext?: boolean;
  readonly headerControls?: ReactNode;
  readonly showLauncher?: boolean | undefined;
  /** Embedded previews may keep the panel open while their outer controls are used. */
  readonly dismissOnOutsideClick?: boolean | undefined;
  readonly inputDisabled?: boolean;
  /** A visible failure replaces the temporary preparation indicator. */
  readonly suppressPreparing?: boolean;
  readonly isSubmitting?: boolean;
  /** Queue preparation is shown in the composer without replacing its draft. */
  readonly queuePreparation?: {
    readonly status: "sending" | "recovery";
    readonly onRecover?: () => void;
    readonly recoveryDisabled?: boolean;
  } | undefined;
  /** A provisional user message is visible while its send is resolved. */
  readonly hasPendingSubmission?: boolean;
  readonly submittingText?: string;
  /** Frozen file changes belong to their completed turn, before its footer. */
  readonly turnAttachment?: (turnId: string) => ReactNode;
  readonly turnFeedback?: (turnId: string) => ReactNode;
  readonly turnAttachmentPaths?: (turnId: string) => ReadonlySet<string>;
  /** Optional content attached to a mock or real assistant message. Kept in the
   * panel so previews and production transcripts use the same message shell. */
  readonly readMessageData?: ReadMessageData;
  readonly messageExtras?: (message: AgentMessageView) => ReactNode;
  readonly messageActions?: (messageId: string) => ReactNode;
  readonly historyActions?: ReactNode;
  readonly historyHeader?: ReactNode;
  readonly searchTarget?: AgentMessageSearchTarget | null | undefined;
  readonly historyReady?: boolean;
  readonly historyError?: boolean | undefined;
  readonly hasEarlierTurns?: boolean | undefined;
  readonly loadingEarlier?: boolean | undefined;
  readonly onLoadEarlier?: ((options?: {
    readonly limitTurns?: number;
    readonly targetTurnId?: string;
    readonly targetItemId?: string;
  }) => Promise<boolean> | void) | undefined;
  readonly draft?: string;
  readonly onDraftChange?: (value: string) => void;
  readonly submissionControls?: ReactNode | ((options: AgentSubmitOptions) => ReactNode);
  readonly contextControls?: ReactNode;
  readonly composerAccessory?: ReactNode | ((options: AgentSubmitOptions) => ReactNode);
  readonly draftResources?: AgentComposerDraftAccess;
  readonly resourceScope?: AgentResourceScope;
  readonly onQueue?: (text: string, userInput?: readonly AgentUserInput[]) => void;
  readonly queueDraftEditing?: boolean;
  readonly queueDisabled?: boolean;
  readonly activePath?: string;
  readonly disabledReason?: string;
  readonly contextUsage?: AgentContextUsage;
  readonly modelGateway?: AgentModelGateway;
  readonly sourceRetrievalAvailable?: boolean;
  readonly resourceGateways?: AgentResourceGateways;
  readonly commandGateway?: AgentCommandGateway;
  readonly commandExecution?: AgentCommandExecution;
  readonly onQueueCommand?: (text: string, originalDraft: string) => void;
  readonly isRunning?: boolean;
  readonly activeTaskKind?: AgentTaskKind | undefined;
  /** Durable start time of the active turn, used to keep elapsed time across remounts. */
  readonly thinkingStartedAtMs?: number;
  readonly conversationTitle?: string;
  readonly conversationRename?: import("../../../public/agentConversations/ConversationHeaderTitle").ConversationTitleRenameAccess;
  readonly messages?: readonly AgentMessageView[];
  readonly childTasks?: readonly AgentChildTaskSummary[];
  readonly completedGoals?: readonly AgentConversationGoalHistoryRecord[];
  readonly onOpenChildTask?: (conversationId: string) => void;
  readonly onReconcileChildTask?: (conversationId: string) => void;
  readonly onResumeChildTask?: (conversationId: string) => void;
  readonly onCancel?: () => void;
  /** Request cancellation of the currently pending send, without assuming it succeeded. */
  readonly onCancelSending?: () => void;
  readonly cancelSendingPending?: boolean;
  readonly onSteer?: (text: string, userInput?: readonly AgentUserInput[]) => void;
  readonly steeringPending?: boolean;
  readonly onOpenChange?: (open: boolean) => void;
  readonly conversationLastModel?: LlmModelSelection | undefined;
  readonly onModelSelectionChange?: (selection: LlmModelSelection | undefined) => void;
  readonly goalMode?: boolean;
  readonly onGoalModeChange?: (enabled: boolean) => void;
  readonly goalModeAllowed?: boolean;
  readonly onGoalAction?: (action: "pause" | "resume" | "clear") => void | Promise<void>;
  readonly onSubmit?: (message: string, options: AgentSubmitOptions) => void | false;
  /** Host prepares commands with the same selected model and resource scope. */
  readonly onSubmitCommand?: (command: string, options: AgentSubmitOptions) => void;
  readonly open?: boolean;
  /** Optional initial size used by embedded previews; regular callers keep the persisted size. */
  readonly defaultSize?: AgentSizePreset;
}
