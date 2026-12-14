export interface StructuredChangeTarget {
  readonly resourceId: string;
  readonly revision: number;
  readonly reviewMode?: "structured" | "text";
}
export interface TextPatchLineStats {
  readonly additions: number;
  readonly deletions: number;
}
export interface TextPatchTarget {
  readonly path: string;
  readonly name?: string | null;
  readonly status: "applied" | "proposed" | "failed" | "unknown";
  readonly message: string;
  readonly changeId?: string;
  readonly generation?: number;
  readonly structuredResource?: StructuredChangeTarget;
  readonly stats?: TextPatchLineStats;
}
function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}
function parseLineStats(value: unknown): TextPatchLineStats | undefined {
  const entry = record(value);
  if (!entry) return undefined;
  const additions = entry.additions;
  const deletions = entry.deletions;
  if (
    typeof additions !== "number"
    || typeof deletions !== "number"
    || !Number.isSafeInteger(additions)
    || !Number.isSafeInteger(deletions)
    || additions < 0
    || deletions < 0
  ) {
    return undefined;
  }
  return { additions, deletions };
}
function statsFromFileDiffs(fileDiffs: unknown): ReadonlyMap<string, TextPatchLineStats> {
  const byPath = new Map<string, TextPatchLineStats>();
  if (!Array.isArray(fileDiffs)) return byPath;
  for (const raw of fileDiffs) {
    const preview = record(raw);
    if (!preview || typeof preview.path !== "string" || preview.omitted === true || !Array.isArray(preview.hunks)) {
      continue;
    }
    let additions = 0;
    let deletions = 0;
    let sawHunk = false;
    for (const rawHunk of preview.hunks) {
      const hunk = record(rawHunk);
      if (!hunk || !Array.isArray(hunk.lines)) continue;
      sawHunk = true;
      for (const line of hunk.lines) {
        if (typeof line !== "string") continue;
        if (line.startsWith("+")) additions += 1;
        else if (line.startsWith("-")) deletions += 1;
      }
    }
    if (sawHunk) {
      byPath.set(preview.path, { additions, deletions });
    }
  }
  return byPath;
}
/** Normalize persisted legacy receipts at the boundary, including messages
 * written before structured-resource metadata became a separate property. */
export function textPatchTargets(content: string): readonly TextPatchTarget[] {
  try {
    const parsed = record(JSON.parse(content));
    const targets = parsed?.targets;
    if (!Array.isArray(targets)) return [];
    const diffStats = statsFromFileDiffs(parsed?.fileDiffs);
    return targets.flatMap((value: unknown): TextPatchTarget[] => {
      const target = record(value);
      if (!target || typeof target.path !== "string" || typeof target.message !== "string"
        || !["applied", "proposed", "failed", "unknown"].includes(String(target.status))) return [];
      let structured = record(target.structuredResource);
      if (!structured) {
        try { structured = record(JSON.parse(target.message)); } catch { /* Ordinary tool text. */ }
      }
      const receipt = record(structured?.receipt);
      const reviewMode: "structured" | "text" | undefined = structured?.reviewMode === "text"
        ? "text"
        : structured?.reviewMode === "structured"
          ? "structured"
          : undefined;
      const structuredResource: StructuredChangeTarget | undefined = structured && typeof structured.resourceId === "string"
        && Number.isSafeInteger(structured.revision) && Number(structured.revision) > 0
        ? {
            resourceId: structured.resourceId,
            revision: Number(structured.revision),
            ...(reviewMode ? { reviewMode } : {}),
          }
        : undefined;
      const identity = target.changeId ?? target.proposalId
        ?? (target.status === "applied" ? receipt?.requestId : undefined);
      const stats = parseLineStats(target.stats) ?? diffStats.get(target.path);
      return [{ path: target.path, status: target.status as TextPatchTarget["status"], message: target.message,
        ...(typeof target.name === "string" ? { name: target.name } : {}),
        ...(typeof identity === "string" && identity ? { changeId: identity } : {}),
        ...(typeof target.generation === "number" ? { generation: target.generation } : {}),
        ...(structuredResource ? { structuredResource } : {}),
        ...(stats ? { stats } : {}),
      }];
    });
  } catch { return []; }
}
