import type { SourceLocator } from "@research-assistant/core/source";
import type { SourceCatalogItem } from "../../services/sourceDomainGateways";
import type { SourceObject } from "./sourceDirectory";

function formatSourceSummary(item: SourceCatalogItem): string {
  const names = item.creators?.map(c => c.name).filter(Boolean) ?? item.authors?.filter(Boolean) ?? [];
  const lead = names.length === 0 ? "" : names.length <= 2 ? names.join(", ") : `${names[0]} et al.`;
  const venue = item.journal || item.venue || "";
  const parts = [lead, item.title, venue, item.year !== undefined ? `(${item.year})` : ""].filter(Boolean);
  return parts.join(". ").replace(/\.\s*\(/gu, " (") || item.id;
}
/** Display names only; routing continues to use the original object identities. */
export function sourceLinkHint(object: SourceObject, locator?: SourceLocator, noteTitle?: string): readonly string[] {
  let lines: string[];
  switch (object.kind) {
    case "sourceItem":
      lines = [formatSourceSummary(object.item)];
      break;
    case "pdf":
      lines = [formatSourceSummary(object.item), object.attachment.displayName];
      break;
    case "note": {
      const title = object.snapshot.page.title || "未命名笔记";
      return [locator?.kind === "block" ? `block in ${title}` : title];
    }
    case "highlight": {
      if (locator?.kind === "block")
        return [`block in ${noteTitle || "高亮笔记"}`];
      lines = [object.note.source.sourceTitle, "高亮"];
      break;
    }
    case "project":
      lines = [`写作项目：${object.project.title}`];
      break;
    case "folder":
      lines = [`写作项目：${object.project.title}`, object.path];
      break;
    case "projectFile":
      lines = [`写作项目：${object.project.title}`, object.file.relativePath];
      break;
    case "asset": return [`${object.asset.assetTitle}：${object.asset.title}`, ...(object.asset.detail ? [object.asset.detail] : [])];
    case "structuredCatalog": return ["全局阅读模板库"];
    case "structuredObject": return [object.resource.title, object.resource.revision === 0 ? "待生成" : `v${object.resource.revision}`];
    case "directory": return [object.title];
    case "systemDocument": return [object.document.name];
    case "root": return ["来源"];
  }
  if (locator?.kind === "line") {
    const { range, pageNumber } = locator;
    const location = `${pageNumber === undefined ? "" : `第 ${pageNumber} 页 · `}line ${range.startLine}-${range.startColumn}:${range.endLine}-${range.endColumn}`;
    if (object.kind === "pdf" || object.kind === "projectFile") {
      lines[1] += ` · ${location}`;
    } else {
      lines.push(location);
    }
  }
  return lines;
}
