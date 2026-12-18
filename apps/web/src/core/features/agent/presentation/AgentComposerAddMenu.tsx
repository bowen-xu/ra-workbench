import { Globe, Network, Plus, Target } from "lucide-react";
import { useState } from "react";
import { ActionMenu, ActionMenuItem } from "../../../public/overlay";
import type { AgentContextScope } from "./AgentContextControl";
import { AgentResourceList, useAgentResources } from "../../../public/agentContext/AgentResourceList";
import type { AgentReferenceInput, AgentResourceScope } from "@research-assistant/core/agent";
import type { AgentResourceGateways } from "../../../public/agentContext/agentResourceGateways";
import { AgentFileMenu } from "../../../public/agentPresentation/AgentFileMenu";

interface AgentComposerAddMenuProps {
  readonly activePath?: string;
  readonly contextScope: AgentContextScope;
  readonly disabled: boolean;
  readonly goalMode: boolean;
  readonly goalModeAllowed?: boolean;
  readonly sourceRetrievalAvailable: boolean;
  readonly includeSourceRetrieval: boolean;
  readonly onContextScopeChange: (value: AgentContextScope) => void;
  readonly onGoalModeChange: (value: boolean) => void;
  readonly onIncludeSourceRetrievalChange: (value: boolean) => void;
  readonly webAccessEnabled?: boolean;
  readonly webAccessOverridden?: boolean;
  readonly onWebAccessToggle?: () => void;
  readonly resourceGateways?: AgentResourceGateways;
  readonly resourceScope?: AgentResourceScope;
  readonly onReferenceSelect?: (reference: AgentReferenceInput) => void;
}

export function AgentComposerAddMenu({ disabled, goalMode, goalModeAllowed = true, sourceRetrievalAvailable, includeSourceRetrieval, onGoalModeChange, onIncludeSourceRetrievalChange, webAccessEnabled = true, webAccessOverridden = false, onWebAccessToggle, resourceGateways, resourceScope, onReferenceSelect, }: AgentComposerAddMenuProps): React.JSX.Element {
  const [open, setOpen] = useState(false);
  const resources = useAgentResources(open, resourceGateways, resourceScope);
  const choices = resources.resources.filter(resource => resource.group !== "files");
  function selectReference(input: AgentReferenceInput): void {
    onReferenceSelect?.(input);
    setOpen(false);
  }
  const hasActiveGoal = goalModeAllowed && goalMode;
  return <ActionMenu keepMounted className={`agent-composer-add${hasActiveGoal || (sourceRetrievalAvailable && includeSourceRetrieval) ? " has-active-option" : ""}`} contentClassName="agent-composer-add-menu" disabled={disabled} label="添加上下文和工具" hint portal placement="top-start" open={open} setOpen={setOpen} trigger={<Plus aria-hidden="true" size={18}/>} triggerClassName="agent-composer-add-trigger">
  <AgentFileMenu open={open} {...(resourceGateways ? { gateways: resourceGateways } : {})} {...(resourceScope ? { scope: resourceScope } : {})} onSelect={selectReference} onClose={() => setOpen(false)}>
  {goalModeAllowed && <ActionMenuItem aria-label="目标模式" className="agent-composer-add-row" disabled={disabled} onClick={() => onGoalModeChange(!goalMode)}>
    <Target aria-hidden="true" size={16}/>
    <span>目标模式</span>
    {goalMode && <span className="agent-composer-add-state">已启用</span>}
  </ActionMenuItem>}
  {sourceRetrievalAvailable && <ActionMenuItem aria-label="参考来源检索" className="agent-composer-add-row" disabled={disabled} onClick={() => onIncludeSourceRetrievalChange(!includeSourceRetrieval)}>
    <Network aria-hidden="true" size={16}/>
    <span>参考来源检索</span>
    {includeSourceRetrieval && <span className="agent-composer-add-state">已启用</span>}
  </ActionMenuItem>}
  {onWebAccessToggle && <ActionMenuItem aria-label="外部网页访问" className="agent-composer-add-row" disabled={disabled} onClick={onWebAccessToggle}>
    <Globe aria-hidden="true" size={16}/>
    <span>外部网页访问</span>
    <span className="agent-composer-add-state">{webAccessEnabled ? (webAccessOverridden ? "已启用 · 本对话" : "已启用") : (webAccessOverridden ? "已禁用 · 本对话" : "已禁用")}</span>
  </ActionMenuItem>}
  <AgentResourceList resources={choices} status={resources.status} groups={["tools", "skills"]} onSelect={selectReference}/>
  </AgentFileMenu>
  </ActionMenu>;
}
