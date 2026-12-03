import { AgentModelControl as SharedAgentModelControl, type AgentModelControlProps } from "../../../public/agentPresentation/AgentModelControl";
export function AgentModelControl({route="agent",label="选择 AI 写作模型",...props}: Omit<AgentModelControlProps, "route" | "label"> & {readonly route?:string;readonly label?:string}): React.JSX.Element {
  return <SharedAgentModelControl {...props} route={route} label={label} />;
}
