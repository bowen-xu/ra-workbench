import type {AgentContextPart, AgentContextSelection} from "@research-assistant/core/agent";

/** Synthetic inventory only; the context dialog, permissions and pagination are production UI. */
export function demoAgentContextCatalog(resourceId: string, paths: readonly string[]): readonly AgentContextSelection[] {
  const part = (resource: AgentContextPart["resource"], label: string): AgentContextPart => ({resource, label, selected: true, access: resource.attachmentId !== undefined ? "readOnly" : "readWrite"});
  const rows: AgentContextSelection[] = [{label: "当前演示项目", resource: {
    kind: "workspace", resourceId, newMemberAccess: "readWrite", groupAccess: "readWrite",
    parts: paths.map(path => part({kind: "workspaceFile", resourceId, path}, path)),
  }}];
  const topics = ["研究方法与可复现性", "证据与论证", "文献综述", "模型与评估", "学术写作", "开放研究"];
  for (let index = 1; index <= 24; index++) {
    const id = `10000000-0000-4000-8000-${String(index).padStart(12, "0")}`;
    rows.push({label: `模拟来源 ${String(index).padStart(2, "0")} · ${topics[(index - 1) % topics.length]}`, resource: {
      kind: "sourceGroup", resourceId: id, newMemberAccess: "readWrite", groupAccess: "readWrite", parts: [
        part({kind: "sourceMetadata", resourceId: id}, "元数据"),
        part({kind: "source", resourceId: id, attachmentId: `20000000-0000-4000-8000-${String(index).padStart(12, "0")}`}, "全文.pdf"),
        part({kind: "sourceNotes", resourceId: id, excludedNoteIds: []}, "阅读笔记"),
        part({kind: "sourcePortrait", resourceId: id}, "对象画像"),
      ],
    }});
  }
  for (let index = 1; index <= 12; index++) {
    const id = `30000000-0000-4000-8000-${String(index).padStart(12, "0")}`;
    rows.push({label: `模拟笔记 ${String(index).padStart(2, "0")} · ${topics[(index - 1) % topics.length]}`, resource: {
      kind: "noteGroup", resourceId: id, newMemberAccess: "readWrite", groupAccess: "readWrite", parts: [part({kind: "note", resourceId: id}, "正文")],
    }});
  }
  return rows;
}
