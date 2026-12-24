import { useMemo, type RefObject } from "react";
import type { AgentConversationSummary } from "@research-assistant/core/agent";
import { useVirtualListWindow } from "../../components/layout/useVirtualListWindow";

const getConversationId = (item: AgentConversationSummary): string => item.id;
const readConversationElementId = (element: HTMLElement): string | undefined => element.dataset.conversationId;

/** Conversation metadata stays in memory while off-screen rows are unmounted. */
export function useConversationListWindow(
  items: readonly AgentConversationSummary[],
  root: RefObject<HTMLElement | null>,
  pinnedId?: string,
) {
  const pinnedIds = useMemo(() => (pinnedId ? [pinnedId] : undefined), [pinnedId]);
  const windowed = useVirtualListWindow({
    items,
    scrollRef: root,
    getItemId: getConversationId,
    estimateHeight: 30,
    rowSelector: "[data-conversation-id]",
    getRowElementId: readConversationElementId,
    scrollOffsetMode: "rect",
    observeAriaExpanded: true,
    ...(pinnedIds ? { pinnedIds } : {}),
  });

  return useMemo(() => ({
    body: windowed.bodyRef,
    rows: windowed.rows,
    bottom: windowed.bottomHeight,
  }), [windowed.bodyRef, windowed.rows, windowed.bottomHeight]);
}
