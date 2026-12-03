import { AgentInputQueue as SharedAgentInputQueue, type AgentInputQueueProps as SharedAgentInputQueueProps } from "../../../public/agentSubmission/AgentInputQueue";
export type AgentInputQueueProps = Omit<SharedAgentInputQueueProps, "className" | "explanation">;
export function AgentInputQueue(props: AgentInputQueueProps): React.JSX.Element {
  return <SharedAgentInputQueue {...props} className="agent-input-queue" explanation="队列会在当前回合结束或宿主空闲时自动发送；展开后可编辑、移除或调整顺序。"/>;
}
