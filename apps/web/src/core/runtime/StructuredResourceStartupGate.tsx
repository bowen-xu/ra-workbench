import { useEffect, useState, type ReactNode } from "react";
import type { AppRuntime } from "./appRuntime";
import { ensureStructuredResourceStartup } from "./structuredResourceStartup";
import { Skeleton } from "../ui";
import "./StructuredResourceStartupGate.css";

const SIDEBAR_WIDTHS = ["78%", "64%", "86%", "58%", "74%", "68%"] as const;

function StartupWorkbenchShellSkeleton(): React.JSX.Element {
  return (
    <div
      className="flex min-h-screen w-full flex-col bg-background text-foreground"
      role="status"
      aria-busy="true"
    >
      <span className="sr-only">正在恢复阅读内容、模板与对话上下文…</span>

      {/* Top 36px window toolbar */}
      <div
        aria-hidden="true"
        className="flex h-9 shrink-0 items-center justify-between border-b border-border bg-card px-3"
      >
        <div className="flex items-center gap-2">
          <Skeleton aria-hidden="true" className="size-5 rounded-md" />
          <Skeleton aria-hidden="true" className="size-5 rounded-md" />
          <div className="ml-2 flex items-center gap-1.5">
            <Skeleton aria-hidden="true" className="h-5 w-24 rounded-full" />
            <Skeleton aria-hidden="true" className="h-5 w-28 rounded-full" />
            <Skeleton aria-hidden="true" className="h-5 w-20 rounded-full" />
          </div>
        </div>
        <div className="flex items-center gap-1.5">
          <Skeleton aria-hidden="true" className="h-5 w-16 rounded-full" />
          <Skeleton aria-hidden="true" className="size-5 rounded-full" />
        </div>
      </div>

      {/* Main workbench shell: 48px nav rail + 240px sidebar + main workspace */}
      <div aria-hidden="true" className="flex min-h-0 flex-1">
        {/* Left 48px navigation rail */}
        <aside className="flex w-12 shrink-0 flex-col items-center justify-between border-r border-border bg-sidebar py-3">
          <div className="flex flex-col items-center gap-3">
            {Array.from({ length: 5 }, (_, index) => (
              <Skeleton key={index} aria-hidden="true" className="size-6 rounded-lg" />
            ))}
          </div>
          <div className="flex flex-col items-center gap-3">
            <Skeleton aria-hidden="true" className="size-6 rounded-lg" />
            <Skeleton aria-hidden="true" className="size-6 rounded-lg" />
          </div>
        </aside>

        {/* Left 240px sidebar */}
        <aside className="hidden w-60 shrink-0 flex-col gap-3 border-r border-border bg-sidebar p-3 sm:flex">
          <div className="flex items-center justify-between gap-2">
            <Skeleton aria-hidden="true" className="h-4 w-24 rounded-md" />
            <Skeleton aria-hidden="true" className="size-6 rounded-full" />
          </div>
          <div className="rounded-xl border border-border bg-card p-1.5">
            <Skeleton aria-hidden="true" className="h-6 w-full rounded-lg" />
          </div>
          <div className="flex flex-col gap-2 rounded-xl border border-border bg-card p-2.5">
            {SIDEBAR_WIDTHS.map((width, index) => (
              <div key={index} className="flex h-7 items-center gap-2 px-1">
                <Skeleton aria-hidden="true" className="size-4 shrink-0 rounded-md" />
                <Skeleton aria-hidden="true" className="h-3.5 rounded-md" style={{ width }} />
              </div>
            ))}
          </div>
        </aside>

        {/* Main workspace header + cards */}
        <div className="flex min-w-0 flex-1 flex-col gap-4 bg-background p-5">
          <div className="flex items-center justify-between gap-4 rounded-2xl border border-border bg-card px-4 py-3">
            <div className="flex flex-col gap-2">
              <Skeleton aria-hidden="true" className="h-5 w-44 rounded-md" />
              <Skeleton aria-hidden="true" className="h-3.5 w-64 rounded-md" />
            </div>
            <div className="flex items-center gap-2">
              <Skeleton aria-hidden="true" className="h-7 w-20 rounded-full" />
              <Skeleton aria-hidden="true" className="h-7 w-24 rounded-full" />
            </div>
          </div>

          <div className="grid min-h-0 flex-1 gap-4 lg:grid-cols-2">
            <div className="flex flex-col gap-3 rounded-2xl border border-border bg-card p-5">
              <Skeleton aria-hidden="true" className="h-5 w-36 rounded-md" />
              <Skeleton aria-hidden="true" className="h-3.5 w-full rounded-md" />
              <Skeleton aria-hidden="true" className="h-3.5 w-11/12 rounded-md" />
              <Skeleton aria-hidden="true" className="h-3.5 w-4/5 rounded-md" />
              <Skeleton aria-hidden="true" className="mt-2 h-28 w-full rounded-xl" />
            </div>
            <div className="flex flex-col gap-3 rounded-2xl border border-border bg-card p-5">
              <Skeleton aria-hidden="true" className="h-5 w-40 rounded-md" />
              <div className="flex flex-col gap-2.5 pt-1">
                {Array.from({ length: 4 }, (_, index) => (
                  <div key={index} className="flex items-center justify-between gap-3 rounded-xl border border-border p-3">
                    <div className="flex flex-1 flex-col gap-1.5">
                      <Skeleton aria-hidden="true" className="h-3.5 w-2/3 rounded-md" />
                      <Skeleton aria-hidden="true" className="h-3 w-2/5 rounded-md" />
                    </div>
                    <Skeleton aria-hidden="true" className="h-5 w-14 rounded-full" />
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

function formatStartupError(reason: unknown): string {
  if (reason instanceof Error && reason.message.trim().length > 0) return reason.message;
  if (typeof reason === "string" && reason.trim().length > 0) return reason;
  if (reason && typeof reason === "object") {
    const record = reason as Record<string, unknown>;
    const code = typeof record.code === "string" ? record.code
      : typeof record.kind === "string" ? record.kind : undefined;
    const message = typeof record.message === "string" ? record.message : undefined;
    const requestId = typeof record.requestId === "string" ? record.requestId : undefined;
    const base = code && message ? `${code}：${message}` : message ?? code;
    if (base) return requestId ? `${base}（请求 ${requestId}）` : base;
  }
  return "旧阅读内容迁移失败，原数据已保留。";
}

/** Business components do not mount until legacy bodies, templates and grants are durable. */
export function StructuredResourceStartupGate({runtime, children}: {
  readonly runtime: AppRuntime;
  readonly children: ReactNode;
}) {
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<{ready: boolean; error?: string}>({ready: false});
  useEffect(() => {
    let active = true;
    setState({ready: false});
    void ensureStructuredResourceStartup(runtime).then(() => {
      if (active) setState({ready: true});
    }).catch(reason => {
      if (active) setState({ready: false, error: formatStartupError(reason)});
    });
    return () => { active = false; };
  }, [runtime, attempt]);
  if (state.ready) return children;
  return (
    <main className={`app-startup-state${state.error ? " app-startup-state--error" : ""}`} aria-label="恢复阅读资源">
      {state.error ? <section role="alert">
        <h1>暂时无法完成数据恢复</h1>
        <p>{state.error}</p>
        <p>完成恢复后即可继续使用对话与阅读功能。</p>
        <button type="button" onClick={() => setAttempt(value => value + 1)}>重试恢复</button>
      </section> : <StartupWorkbenchShellSkeleton />}
    </main>
  );
}
