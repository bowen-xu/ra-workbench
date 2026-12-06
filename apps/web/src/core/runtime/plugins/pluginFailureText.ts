interface FailureLink {
  readonly text: string;
  readonly cause: unknown;
}

function text(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

/** One link of a failure chain. Plugin-phase errors keep their stable code,
 * plugin id, view, phase and expected/actual values; only the package entry
 * URL is dropped, because the plugin id already names that package. */
function link(reason: unknown): FailureLink {
  if (reason instanceof Error) {
    const cause = (reason as {cause?: unknown}).cause;
    const value = reason as Error & {readonly code?: unknown; readonly pluginId?: unknown; readonly viewId?: unknown;
      readonly phase?: unknown; readonly timeoutMs?: unknown; readonly diagnostic?: unknown};
    if (reason.name === "RuntimePluginWorkbenchError") {
      const code = text(value.code), pluginId = text(value.pluginId), phase = text(value.phase), viewId = text(value.viewId);
      if (code !== undefined && pluginId !== undefined) return {cause, text: `${code}: ${pluginId}`
        + (code === "plugin_dependency_failed" ? (phase === undefined ? "" : `（依赖 ${phase}）`)
          : `${viewId === undefined ? "" : ` / ${viewId}`}${phase === undefined ? "" : ` / ${phase}`}`)
        + (typeof value.timeoutMs === "number" ? ` / ${value.timeoutMs}ms` : "")};
    }
    if (reason.name === "RuntimePluginLoadError") {
      const diagnostic = value.diagnostic && typeof value.diagnostic === "object"
        ? value.diagnostic as {readonly code?: unknown; readonly pluginId?: unknown; readonly field?: unknown;
          readonly expected?: unknown; readonly actual?: unknown} : {};
      const code = text(diagnostic.code), pluginId = text(diagnostic.pluginId), field = text(diagnostic.field);
      const expected = text(diagnostic.expected);
      if (code !== undefined && pluginId !== undefined) return {cause, text: `${code}: ${pluginId}`
        + (field === undefined ? "" : ` / ${field}`)
        + (expected === undefined ? "" : `（需要 ${expected}，实际 ${text(diagnostic.actual) ?? "未提供"}）`)};
    }
    // Plugin-phase classes name themselves in their message already.
    const name = reason.name && reason.name !== "Error" && !reason.name.startsWith("RuntimePlugin") ? `${reason.name}: ` : "";
    return {cause, text: name + reason.message};
  }
  if (reason && typeof reason === "object") {
    // Native bridge rejections arrive as plain code/message records.
    const value = reason as {readonly code?: unknown; readonly message?: unknown; readonly cause?: unknown};
    const code = text(value.code), message = text(value.message);
    if (code !== undefined || message !== undefined) {
      return {cause: value.cause, text: `${code ?? ""}${code !== undefined && message !== undefined ? "：" : ""}${message ?? ""}`};
    }
  }
  const described = String(reason);
  // An Event or other opaque object carries no safe text of its own.
  return {text: described.startsWith("[object ") ? "" : described, cause: undefined};
}

function describe(reason: unknown, seen: Set<unknown>): string {
  if (reason === undefined || reason === null || seen.has(reason) || seen.size >= 24) return "";
  seen.add(reason);
  // Sibling members of one aggregate are alternatives, not causes of each other.
  if (reason instanceof AggregateError) {
    const members = reason.errors.map(item => describe(item, seen)).filter(Boolean).join("；");
    return [members, describe((reason as {cause?: unknown}).cause, seen)].filter(Boolean).join(" ← ");
  }
  const described = link(reason);
  const cause = describe(described.cause, seen);
  if (described.text === "") return cause;
  return cause === "" ? described.text : `${described.text} ← ${cause}`;
}

/** User-visible text for one plugin failure and its cause chain. Every stable
 * error code, plugin id, view, phase and safe original cause is retained, so a
 * report stays actionable without repeating package entry URLs. */
export function pluginFailureText(reason: unknown): string {
  return describe(reason, new Set());
}
