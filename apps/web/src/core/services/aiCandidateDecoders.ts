import type { AiEvidenceItem } from "@research-assistant/core/ai";

type JsonRecord = Readonly<Record<string, unknown>>;

function record(value: unknown): JsonRecord | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? value as JsonRecord : undefined;
}
function string(value: unknown): string | undefined { return typeof value === "string" ? value : undefined; }
function integer(value: unknown): number | undefined { return Number.isSafeInteger(value) ? value as number : undefined; }
function optionalString(value: unknown): string | null | undefined { return value === undefined ? null : string(value); }
function oneOf<const Values extends readonly string[]>(value: unknown, values: Values): Values[number] | undefined {
  return typeof value === "string" && values.includes(value) ? value as Values[number] : undefined;
}

export function decodeEvidenceItem(value: unknown): AiEvidenceItem | undefined {
  const data = record(value); if (data === undefined) return undefined;
  const id = string(data.id); const citationKey = string(data.citationKey); const ordinal = integer(data.ordinal);
  const anchorId = string(data.anchorId); const ownerId = string(data.ownerId ?? data.paperId); const ownerTitle = string(data.ownerTitle ?? data.paperTitle);
  const attachmentId = string(data.attachmentId); const contentSha256 = string(data.contentSha256);
  const pageIndex = integer(data.pageIndex); const pageLabel = optionalString(data.pageLabel);
  const quoteExact = string(data.quoteExact); const quotePrefix = string(data.quotePrefix); const quoteSuffix = string(data.quoteSuffix);
  const contextText = string(data.contextText); const relationKind = oneOf(data.relationKind, ["direct_quote", "context"] as const);
  const validationStatus = oneOf(data.validationStatus, ["valid", "invalid"] as const); const createdAt = string(data.createdAt);
  const currentAnchorStatus = oneOf(data.currentAnchorStatus, [
    "exact", "page_level", "stale", "missing",
  ] as const);
  if (id === undefined || citationKey === undefined || ordinal === undefined || anchorId === undefined
    || ownerId === undefined || ownerTitle === undefined || attachmentId === undefined
    || contentSha256 === undefined || pageIndex === undefined || pageLabel === undefined
    || quoteExact === undefined || quotePrefix === undefined || quoteSuffix === undefined
    || contextText === undefined || relationKind === undefined || validationStatus === undefined
    || currentAnchorStatus === undefined
    || createdAt === undefined) return undefined;
  return { id, citationKey, ordinal, anchorId, ownerId, ownerTitle, attachmentId,
    contentSha256, pageIndex, quoteExact, quotePrefix, quoteSuffix, contextText,
    relationKind, validationStatus, currentAnchorStatus, createdAt,
    ...(pageLabel === null ? {} : { pageLabel }) };
}
