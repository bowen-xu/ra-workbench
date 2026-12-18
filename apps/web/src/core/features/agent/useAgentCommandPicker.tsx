import { Minimize2, Target } from "lucide-react";
import { useEffect, useRef, useState, type RefObject } from "react";
import { ActionMenuItem, InputActionMenu, useActionMenuStore } from "../../components/ActionMenu";
import { notify } from "../../services/notifications";
import type { AgentComposerInputHandle, AgentComposerKeyEvent } from "./AgentComposerTextInput";
import { agentComposerCommands, composerCommandQuery, readComposerCommand } from "./agentComposerCommands";
import type { AgentCommandGateway } from "./agentCommandGateway";
import { useAgentCommandExecution, type AgentCommandExecution } from "./useAgentCommandExecution";
import "./AgentCommandPicker.css";
/** Resolve commands before message dispatch; the host chooses queue or execution. */

export type AgentCommandIntent = "send" | "queue" | "steer";

export function useAgentCommandPicker({ text, input, change, gateway, conversationId, afterMessageId, commandExecution, onCommand, onGoalCommand, goalModeAllowed = true, onCommandFailure }: {
  readonly onCommandFailure?: () => Promise<void>;
  readonly commandExecution?: AgentCommandExecution;
  readonly onCommand?: (text: string, intent: AgentCommandIntent) => void;
  readonly onGoalCommand?: (objective: string, intent: AgentCommandIntent) => void;
  readonly goalModeAllowed?: boolean;
  readonly text: string;
  readonly input: RefObject<AgentComposerInputHandle | null>;
  readonly change: (text: string) => void;
  readonly gateway?: AgentCommandGateway;
  readonly conversationId?: string;
  readonly afterMessageId?: string | undefined;
}) {
  const local = useAgentCommandExecution({
    text,
    change,
    afterMessageId,
    enabled: !commandExecution,
    ...(onCommandFailure ? { onFailure: onCommandFailure } : {}),
    ...(gateway ? { gateway } : {}),
    ...(conversationId ? { conversationId } : {}),
  });
  const execution = commandExecution ?? local;
  const [query, setQuery] = useState<{
    text: string;
    value: string;
  } | null>(null);
  const [index, setIndex] = useState(0);
  const menuRef = useRef<HTMLDivElement>(null);
  const dismissedText = useRef<string | null>(null);
  function close(value = text): void {
    dismissedText.current = value;
    setQuery(null);
    setIndex(0);
  }
  const liveQuery = query === null
    ? null
    : query.text === text
      ? query.value
      : composerCommandQuery(text, input.current?.selectionStart ?? text.length);
  const visible = liveQuery !== null && dismissedText.current !== text;
  const store = useActionMenuStore({
    open: visible,
    setOpen: open => {
      if (!open)
        close();
    },
    placement: "top-start",
    virtualFocus: true,
  });
  const availableCommands = goalModeAllowed
    ? agentComposerCommands
    : agentComposerCommands.filter(command => command.name !== "goal");
  const candidates = visible ? availableCommands.filter(command => command.name.startsWith(liveQuery.toLowerCase())) : [];
  const selectedIndex = candidates.length > 0 ? Math.min(index, candidates.length - 1) : 0;
  useEffect(() => {
    const element = input.current instanceof HTMLElement ? input.current : input.current?.element;
    store.setAnchorElement(element ?? null);
    store.setDisclosureElement(element ?? null);
  }, [store, input, visible]);
  useEffect(() => {
    if (!visible)
      return;
    const dismiss = (event: PointerEvent) => {
      if (event.target instanceof Node && !menuRef.current?.contains(event.target) && !(input.current instanceof HTMLElement ? input.current : input.current?.element)?.contains(event.target)) {
        close();
      }
    };
    document.addEventListener("pointerdown", dismiss);
    return () => document.removeEventListener("pointerdown", dismiss);
  }, [visible, input]);
  function update(value: string, caret: number): void {
    if (dismissedText.current === value)
      return;
    const next = composerCommandQuery(value, caret);
    setQuery(prev => {
      if (next === null)
        return null;
      if (prev && prev.text === value && prev.value === next)
        return prev;
      return { text: value, value: next };
    });
    if (next !== query?.value)
      setIndex(0);
  }
  function consumeCommand(value = text, intent: AgentCommandIntent = "send"): boolean {
    const command = readComposerCommand(value);
    if (!command)
      return false;
    close();
    if (command.name === "compact" && !command.arguments) {
      if (onCommand) {
        onCommand("/compact", intent);
      } else {
        void execution.compact(text);
      }
    } else if (command.name === "compact") {
      notify.error("/compact 不接受参数，请只输入 /compact。");
    } else if (command.name === "goal") {
      if (!goalModeAllowed) {
        notify.info("当前上下文已关闭目标模式");
      } else if (onGoalCommand) {
        onGoalCommand(command.arguments, intent);
      } else if (onCommand) {
        onCommand(command.arguments ? `/goal ${command.arguments}` : "/goal", intent);
      } else {
        notify.error("当前窗口暂不支持 /goal。");
      }
    } else {
      notify.error(command.name ? `未知命令：/${command.name}。` : "请选择一个命令。");
    }
    return true;
  }
  function keyDown(event: AgentComposerKeyEvent): boolean {
    if (event.keyCode === 229)
      return true;
    if (event.nativeEvent.isComposing)
      return false;
    if (visible && event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      close();
      return true;
    }
    if (visible && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
      event.preventDefault();
      event.stopPropagation();
      if (candidates.length > 0) {
        setIndex((selectedIndex + (event.key === "ArrowDown" ? 1 : -1) + candidates.length) % candidates.length);
      }
      return true;
    }
    if (event.shiftKey || event.altKey || (event.key !== "Enter" && event.key !== "Tab")) {
      return false;
    }
    if (visible && candidates.length && !event.metaKey && !event.ctrlKey) {
      event.preventDefault();
      event.stopPropagation();
      const selected = candidates[selectedIndex] ?? candidates[0]!;
      consumeCommand(`/${selected.name}`, event.key === "Tab" ? "queue" : "send");
      return true;
    }
    if (!readComposerCommand(text))
      return false;
    event.preventDefault();
    event.stopPropagation();
    consumeCommand(text, event.metaKey || event.ctrlKey ? "steer" : event.key === "Tab" ? "queue" : "send");
    return true;
  }
  return {
    update,
    keyDown,
    consumeCommand,
    close,
    contextUsage: execution.usage,
    commandActivities: execution.activities,
    commandPending: execution.pending,
    executeCommand: execution.compact,
    // Programmatic editor synchronization is not a new edit after dismissal.
    // Programmatic editor synchronization is not a new edit after dismissal.
    edited: (value: string) => {
      if (value !== dismissedText.current)
        dismissedText.current = null;
    },
    menu: <>{visible ? <InputActionMenu store={store} label="Agent 命令" className="agent-command-picker"><div ref={menuRef}>
    <div className="agent-command-picker-title">命令</div>
    {candidates.map((command, itemIndex) => <ActionMenuItem key={command.name} className={`agent-command-picker-item${itemIndex === selectedIndex ? " is-selected" : ""}`} onPointerMove={() => setIndex(itemIndex)} onMouseDown={event => event.preventDefault()} onClick={() => consumeCommand(`/${command.name}`)}>
    {command.name === "goal" ? <Target aria-hidden="true"/> : <Minimize2 aria-hidden="true"/>}<span><strong>/{command.name}</strong><small>{command.description}</small></span>
    </ActionMenuItem>)}
    {!candidates.length && <p className="agent-command-picker-empty">没有匹配的命令</p>}
  </div></InputActionMenu> : null}</>,
  };
}
