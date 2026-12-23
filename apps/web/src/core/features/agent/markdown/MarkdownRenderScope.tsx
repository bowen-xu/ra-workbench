import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { MarkdownRenderQueue } from "./MarkdownRenderQueue";
import { createMarkdownWorker } from "./createMarkdownWorker";

const context = createContext<MarkdownRenderQueue | null>(null);
function createLocalQueue(): MarkdownRenderQueue {
  return new MarkdownRenderQueue(createMarkdownWorker);
}
function createScopeQueue(): MarkdownRenderQueue {
  return new MarkdownRenderQueue(createMarkdownWorker, { keepWorkerAlive: true });
}
function LocalMarkdownRenderScope({ children }: { readonly children: ReactNode }): React.JSX.Element {
  const [queue] = useState(createScopeQueue);
  useEffect(() => () => queue.destroy(), [queue]);
  return <context.Provider value={queue}>{children}</context.Provider>;
}
/** Reuse an outer shared MarkdownRenderScope when present (e.g. AgentCanvasShell)
 * so conversation switches preserve the Web Worker and compiled AST LRU cache;
 * standalone surfaces and tests fall back to a local scope cleaned up on unmount. */
export function MarkdownRenderScope({ children }: { readonly children: ReactNode }): React.JSX.Element {
  const outer = useContext(context);
  return outer ? <>{children}</> : <LocalMarkdownRenderScope>{children}</LocalMarkdownRenderScope>;
}
export function useMarkdownRenderQueue(): MarkdownRenderQueue {
  const shared = useContext(context);
  const [local] = useState(createLocalQueue);
  return shared ?? local;
}
