import type { ToolCall } from '@research-assistant/agent-core/model';
import { RunError, ToolExecutor, ToolNameResolution, type ToolOutput } from '@research-assistant/agent-core/runner';
import { OwnedToolRegistration } from '@research-assistant/agent-core/tool-registry';
import { COLLAB_TOOL_NAMES, type SubagentRole } from './types.mts';

const MUTATING_TOOL_NAMES: ReadonlySet<string> = new Set([
  'research_apply_patch',
  'research_deliver_workspace_changes',
  'research_propose_note_rewrite',
  'research_exec',
  'research_process',
]);

const NESTED_SUBTASK_TOOL_NAMES: ReadonlySet<string> = new Set([
  ...COLLAB_TOOL_NAMES,
  'research_spawn_subtask',
]);

function isDisallowedForSubagent(name: string, namespace: string | null, role: SubagentRole): boolean {
  if (namespace === null && NESTED_SUBTASK_TOOL_NAMES.has(name)) {
    return true;
  }
  if (role === 'explorer') {
    // Explorer role is strictly read-only: block built-in mutating tools and external MCP mutations.
    if (namespace !== null) {
      return true;
    }
    if (MUTATING_TOOL_NAMES.has(name)) {
      return true;
    }
  }
  return false;
}

class SubagentFilteredExecutor extends ToolExecutor {
  constructor(
    private readonly inner: ToolExecutor,
    private readonly role: SubagentRole,
  ) {
    super();
  }
  private blocked(call: ToolCall): boolean {
    return isDisallowedForSubagent(call.name, call.namespace, this.role);
  }
  override resolveName(name: string): ToolNameResolution {
    if (isDisallowedForSubagent(name, null, this.role)) {
      return ToolNameResolution.NotFound;
    }
    return this.inner.resolveName(name);
  }
  override resolveQualifiedName(namespace: string | null, name: string): ToolNameResolution {
    if (isDisallowedForSubagent(name, namespace, this.role)) {
      return ToolNameResolution.NotFound;
    }
    return this.inner.resolveQualifiedName(namespace, name);
  }
  override childCreationIntent(call: ToolCall) {
    return this.blocked(call) ? null : this.inner.childCreationIntent(call);
  }
  override supportsParallel(call: ToolCall): boolean {
    return !this.blocked(call) && this.inner.supportsParallel(call);
  }
  override cancellationSafeToDrop(call: ToolCall): boolean {
    return !this.blocked(call) && this.inner.cancellationSafeToDrop(call);
  }
  override requiresResultReceipt(call: ToolCall): boolean {
    return !this.blocked(call) && this.inner.requiresResultReceipt(call);
  }
  override cancelPending(call: ToolCall): Promise<void> {
    if (this.blocked(call)) {
      throw new RunError('ToolNotFound');
    }
    return this.inner.cancelPending(call);
  }
  override validate(call: ToolCall): void | Promise<void> {
    if (this.blocked(call)) {
      throw new RunError('ToolNotFound');
    }
    return this.inner.validate(call);
  }
  override authorizeAndExecute(call: ToolCall, signal?: AbortSignal): Promise<ToolOutput> {
    if (this.blocked(call)) {
      throw new RunError('ToolNotFound');
    }
    return this.inner.authorizeAndExecute(call, signal);
  }
  override resultCommitted(call: ToolCall): Promise<void> {
    if (this.blocked(call)) {
      throw new RunError('ToolNotFound');
    }
    return this.inner.resultCommitted(call);
  }
  override finalizationCall() {
    return this.role === 'explorer' ? Promise.resolve(null) : this.inner.finalizationCall();
  }
  override releaseForFinalization() {
    return this.inner.releaseForFinalization();
  }
}

export function filterToolsForSubagent(
  existing: OwnedToolRegistration,
  role: SubagentRole,
): OwnedToolRegistration {
  const [definitions, executor] = existing.intoParts();
  const filteredDefinitions = definitions.filter(
    tool => !isDisallowedForSubagent(tool.name, tool.namespace, role),
  );
  return OwnedToolRegistration.new(
    filteredDefinitions,
    new SubagentFilteredExecutor(executor, role),
  );
}

export function subagentRoleInstructions(role: SubagentRole, title: string): string {
  const toolReadingRule =
    `- **Complete Tool-Driven Source Reading Rule**: Raw source text is NEVER pre-copied into your prompt. Whenever your task specifies an assigned PDF/source location (\`fileId\`/\`sourceId\` and \`startPage..endPage\`), you MUST read **100% of that assigned range yourself** via \`research_read_source\`:\n` +
    `  1. First call \`research_read_source({ fileId, view: "text", startPage, endPage, startChar: 0, maxChars: 8000 })\` to read the opening window and inspect \`totalChars\` and \`nextChar\`.\n` +
    `  2. Whenever \`nextChar\` is non-null, emit **parallel \`research_read_source\` calls in batches of at most 12 calls per turn** covering all remaining 8,000-character windows (\`startChar: 8000\`, \`16000\`, \`24000\`, … up to \`totalChars\`, keeping the exact same \`startPage\` and \`endPage\`; if >12 windows remain, read the first 12 in parallel and the remaining windows in the immediate next turn) until \`nextChar === null\` so every page through \`=== Page <endPage> ===\` is completely read! Never stop after reading only the first 8,000-character window.\n` +
    `  3. If 1–3 decisive displayed \`[formula]\` blocks need exact mathematical glyph verification, call \`research_read_source({ fileId, view: "structured", startPage: p, endPage: p })\` on those specific pages.\n`;
  if (role === 'explorer') {
    return (
      `\n\n## Subagent Role: Explorer (Read-Only)\n` +
      `You are running as a dedicated read-only research subagent ("${title}"). ` +
      `You cannot modify files, notes, or external state, and you cannot spawn further subagents.\n` +
      toolReadingRule +
      `- Thoroughly analyze every page and section in your assigned range, record exact section numbers, 1-based \`=== Page N ===\` numbers, and the canonical \`sourceUrl\`, and return a complete, strictly source-grounded report in a single turn without asking follow-up questions.`
    );
  }
  return (
    `\n\n## Subagent Task ("${title}")\n` +
    `You are running as a bounded execution subagent (${role}) delegated by a parent session. ` +
    `You cannot spawn further subagents.\n` +
    toolReadingRule +
    `- Complete your assigned authoring or editing task thoroughly within your authorized scope. Whenever your task requires writing or patching a target \`source://\` resource, verify that \`research_apply_patch\` returns \`status: "applied"\` (repairing any validation errors immediately via \`research_read_file(..., view: "candidate")\`) before returning your concise completion summary.`
  );
}
