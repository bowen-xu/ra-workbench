/** UI command identities are independent of resource references and model input. */
export const agentComposerCommands = [
  { name: "compact", description: "压缩当前对话上下文" },
  { name: "goal", description: "目标模式（支持 /goal <目标>、pause、resume、clear）" },
] as const;

export type AgentGoalCommandAction =
  | { readonly type: "toggle" }
  | { readonly type: "activate"; readonly objective: string }
  | { readonly type: "pause" }
  | { readonly type: "resume" }
  | { readonly type: "clear" };

export function parseGoalCommandArguments(args: string): AgentGoalCommandAction {
  const trimmed = args.trim();
  if (!trimmed) return { type: "toggle" };
  const lowered = trimmed.toLowerCase();
  if (lowered === "pause") return { type: "pause" };
  if (lowered === "resume") return { type: "resume" };
  if (lowered === "clear") return { type: "clear" };
  return { type: "activate", objective: trimmed };
}

/** A command occupies the whole input. Paths and slashes in prose stay ordinary text. */
export function readComposerCommand(text: string): { name: string; arguments: string } | null {
  const match = /^[ \t]*\/([a-zA-Z][\w-]*|)(?:[ \t]+([^\r\n]*))?[ \t]*$/u.exec(text);
  return match ? { name: match[1]!, arguments: (match[2] ?? "").trim() } : null;
}

export function composerCommandQuery(text: string, caret: number): string | null {
  if (!/^[ \t]*\/[\w-]*[ \t]*$/u.test(text)) return null;
  const match = /^[ \t]*\/([\w-]*)$/u.exec(text.slice(0, caret));
  return match?.[1] ?? null;
}
