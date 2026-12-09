import { isStoredWordExplanation, type StoredWordExplanation, type WordExplanationDraft, type WordExplanationStore } from "@research-assistant/core/dictionary";
import { getAppStorage } from "../runtime/appStorage";
import { isDesktopRuntime } from "../runtime/platformCore";
import { resolveAppGateway } from "../runtime/appRuntime";

function decode(value: unknown): StoredWordExplanation {
  if (!isStoredWordExplanation(value)) throw new Error("词义解释存储格式无效。");
  return value;
}
function retiredDesktopWordExplanationStore(operation: string): Promise<never> {
  return Promise.reject(new Error(`旧 Core 词义解释命令 ${operation} 已退场；桌面端请通过文献插件词义解释存储执行。`));
}
const desktop: WordExplanationStore = {
  remove: () => retiredDesktopWordExplanationStore("delete_word_explanation"),
  list: () => retiredDesktopWordExplanationStore("list_word_explanations"),
  save: () => retiredDesktopWordExplanationStore("save_word_explanation"),
};
function key(attachmentId: string): string { return `word-explanations-v1:${attachmentId}`; }
/** Local browser persistence port, also injected into the production preview tree. */
export function createBrowserWordExplanationStore(): WordExplanationStore {
  function read(attachmentId: string): StoredWordExplanation[] {
    const raw = getAppStorage().getItem(key(attachmentId));
    if (raw === null) return [];
    const value: unknown = JSON.parse(raw);
    if (!Array.isArray(value)) throw new Error("本地词义解释列表无效。");
    return value.map(decode);
  }
  return {
    async remove(record) { getAppStorage().setItem(key(record.attachmentId), JSON.stringify(read(record.attachmentId).filter(value => value.id !== record.id))); },
    async list(attachmentId, contentSha256) { return read(attachmentId).filter(value => value.contentSha256 === contentSha256); },
    async save(draft: WordExplanationDraft) {
      const values = read(draft.attachmentId);
      const sameSource = (value: StoredWordExplanation): boolean => value.contentSha256 === draft.contentSha256 && JSON.stringify(value.segments) === JSON.stringify(draft.segments);
      const record = decode({ ...draft, id: values.find(sameSource)?.id ?? crypto.randomUUID() });
      getAppStorage().setItem(key(draft.attachmentId), JSON.stringify([...values.filter(value => !sameSource(value)), record]));
      return record;
    },
  };
}
const browser = createBrowserWordExplanationStore();
export function getWordExplanationStore(): WordExplanationStore {
  return resolveAppGateway("getWordExplanationStore", isDesktopRuntime() ? desktop : browser);
}
