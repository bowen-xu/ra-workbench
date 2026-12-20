import type { DeferredPluginView } from "./runtime/plugins/runtimePluginWorkbench";
import { SidebarMenuSkeleton, Skeleton } from "../core/public/ui";

const GALLERY_ICON_HINTS = new Set(["shapes", "network", "layout-grid", "images", "gallery-horizontal", "boxes"]);
const DOCUMENT_ICON_HINTS = new Set(["file-text", "notebook-pen", "scroll-text", "file-pen"]);

function resolveDeferredPreset(view: DeferredPluginView): "editor" | "reader" | "gallery" | "document" | "shell" {
  if (view.sourceRole === "editor") return "editor";
  if (view.sourceRole === "reader") return "reader";
  if (view.icon && GALLERY_ICON_HINTS.has(view.icon)) return "gallery";
  if (view.icon && DOCUMENT_ICON_HINTS.has(view.icon)) return "document";
  return "shell";
}

/** Matches CoreNoteWorkspace: top 40px breadcrumb/action bar + centered 760px document column. */
export function NotesWorkspaceSkeleton({ statusText = "正在载入笔记工作区…" }: {
  readonly statusText?: string;
}): React.JSX.Element {
  return (
    <section
      className="flex min-h-0 flex-1 flex-col bg-card text-card-foreground dark:bg-background"
      role="status"
      aria-busy="true"
    >
      <span className="sr-only">{statusText}</span>

      {/* Sticky 40px breadcrumb & action bar */}
      <div
        aria-hidden="true"
        className="flex h-10 shrink-0 items-center justify-between border-b border-border px-4"
      >
        <div className="flex items-center gap-2">
          <Skeleton aria-hidden="true" className="h-4 w-16 rounded-md" />
          <Skeleton aria-hidden="true" className="h-3 w-3 rounded-sm" />
          <Skeleton aria-hidden="true" className="h-4 w-28 rounded-md" />
        </div>
        <div className="flex items-center gap-1.5">
          <Skeleton aria-hidden="true" className="size-6 rounded-full" />
          <Skeleton aria-hidden="true" className="size-6 rounded-full" />
          <Skeleton aria-hidden="true" className="size-6 rounded-full" />
        </div>
      </div>

      {/* Centered 760px document body */}
      <div aria-hidden="true" className="mx-auto flex w-full max-w-[760px] flex-1 flex-col gap-5 px-8 py-10">
        <Skeleton aria-hidden="true" className="h-9 w-2/5 rounded-lg" />

        <div className="flex items-center gap-2">
          <Skeleton aria-hidden="true" className="h-5 w-20 rounded-full" />
          <Skeleton aria-hidden="true" className="h-5 w-24 rounded-full" />
          <Skeleton aria-hidden="true" className="h-5 w-16 rounded-full" />
        </div>

        <div className="flex flex-col gap-2.5 pt-2">
          <Skeleton aria-hidden="true" className="h-3.5 w-full rounded-md" />
          <Skeleton aria-hidden="true" className="h-3.5 w-11/12 rounded-md" />
          <Skeleton aria-hidden="true" className="h-3.5 w-4/5 rounded-md" />
        </div>

        <div className="flex flex-col gap-2.5">
          <Skeleton aria-hidden="true" className="h-3.5 w-full rounded-md" />
          <Skeleton aria-hidden="true" className="h-3.5 w-5/6 rounded-md" />
          <Skeleton aria-hidden="true" className="h-3.5 w-3/4 rounded-md" />
          <Skeleton aria-hidden="true" className="h-3.5 w-2/3 rounded-md" />
        </div>

        <Skeleton aria-hidden="true" className="h-36 w-full rounded-xl border border-border" />

        <div className="flex flex-col gap-2.5">
          <Skeleton aria-hidden="true" className="h-3.5 w-full rounded-md" />
          <Skeleton aria-hidden="true" className="h-3.5 w-10/12 rounded-md" />
          <Skeleton aria-hidden="true" className="h-3.5 w-3/5 rounded-md" />
        </div>
      </div>
    </section>
  );
}

/** Split IDE skeleton: 220px file-tree sidebar + center editor + right preview pane. */
function SplitEditorWorkspaceSkeleton({ statusText }: { readonly statusText: string }): React.JSX.Element {
  return (
    <section
      className="flex min-h-0 flex-1 bg-background text-foreground"
      role="status"
      aria-busy="true"
    >
      <span className="sr-only">{statusText}</span>

      {/* Left 220px file tree */}
      <aside
        aria-hidden="true"
        className="flex w-[220px] shrink-0 flex-col gap-2 border-r border-border bg-sidebar p-3"
      >
        <div className="flex items-center justify-between px-1 pb-1">
          <Skeleton aria-hidden="true" className="h-4 w-24 rounded-md" />
          <Skeleton aria-hidden="true" className="size-6 rounded-full" />
        </div>
        <div className="flex flex-col gap-1 rounded-xl border border-border bg-card p-1.5">
          {Array.from({ length: 7 }, (_, index) => (
            <SidebarMenuSkeleton key={index} showIcon aria-hidden="true" />
          ))}
        </div>
      </aside>

      {/* Split center editor & right preview */}
      <div aria-hidden="true" className="grid min-w-0 flex-1 grid-cols-1 gap-3 p-3 lg:grid-cols-2">
        <div className="flex min-h-0 flex-col gap-3 rounded-2xl border border-border bg-card p-4">
          <div className="flex items-center justify-between border-b border-border pb-2.5">
            <div className="flex items-center gap-2">
              <Skeleton aria-hidden="true" className="h-6 w-24 rounded-full" />
              <Skeleton aria-hidden="true" className="h-6 w-20 rounded-full" />
            </div>
            <Skeleton aria-hidden="true" className="h-6 w-16 rounded-full" />
          </div>
          <div className="flex flex-col gap-2.5 pt-1">
            {["65%", "92%", "84%", "78%", "96%", "52%", "88%", "74%", "90%", "60%"].map((width, index) => (
              <Skeleton key={index} aria-hidden="true" className="h-3.5 rounded-md" style={{ width }} />
            ))}
          </div>
        </div>

        <div className="hidden min-h-0 flex-col gap-4 rounded-2xl border border-border bg-card p-6 lg:flex">
          <div className="flex items-center justify-between border-b border-border pb-3">
            <Skeleton aria-hidden="true" className="h-4 w-28 rounded-md" />
            <div className="flex items-center gap-1.5">
              <Skeleton aria-hidden="true" className="size-6 rounded-full" />
              <Skeleton aria-hidden="true" className="size-6 rounded-full" />
            </div>
          </div>
          <Skeleton aria-hidden="true" className="h-7 w-1/2 rounded-lg" />
          <div className="flex flex-col gap-2">
            <Skeleton aria-hidden="true" className="h-3.5 w-full rounded-md" />
            <Skeleton aria-hidden="true" className="h-3.5 w-11/12 rounded-md" />
            <Skeleton aria-hidden="true" className="h-3.5 w-4/5 rounded-md" />
          </div>
          <Skeleton aria-hidden="true" className="h-44 w-full rounded-xl border border-border" />
        </div>
      </div>
    </section>
  );
}

/** 3-pane table/detail reader workspace skeleton (plugin-neutral layout preset). */
function ThreePaneTableWorkspaceSkeleton({ statusText }: { readonly statusText: string }): React.JSX.Element {
  return (
    <section
      className="flex min-h-0 flex-1 bg-background text-foreground"
      role="status"
      aria-busy="true"
    >
      <span className="sr-only">{statusText}</span>

      {/* Left filter sidebar */}
      <aside
        aria-hidden="true"
        className="hidden w-56 shrink-0 flex-col gap-2 border-r border-border bg-sidebar p-3 md:flex"
      >
        <Skeleton aria-hidden="true" className="h-8 w-full rounded-xl" />
        <div className="flex flex-col gap-1 rounded-xl border border-border bg-card p-1.5">
          {Array.from({ length: 6 }, (_, index) => (
            <SidebarMenuSkeleton key={index} showIcon aria-hidden="true" />
          ))}
        </div>
      </aside>

      {/* Center table list */}
      <div aria-hidden="true" className="flex min-w-0 flex-1 flex-col gap-3 p-4">
        <div className="flex items-center justify-between gap-3 rounded-2xl border border-border bg-card px-3.5 py-2.5">
          <Skeleton aria-hidden="true" className="h-7 w-56 rounded-full" />
          <div className="flex items-center gap-2">
            <Skeleton aria-hidden="true" className="h-7 w-20 rounded-full" />
            <Skeleton aria-hidden="true" className="h-7 w-24 rounded-full" />
          </div>
        </div>
        <div className="flex flex-1 flex-col overflow-hidden rounded-2xl border border-border bg-card">
          <div className="grid grid-cols-[2fr_1fr_72px_88px] gap-3 border-b border-border px-4 py-3">
            <Skeleton aria-hidden="true" className="h-3.5 w-20 rounded-md" />
            <Skeleton aria-hidden="true" className="h-3.5 w-16 rounded-md" />
            <Skeleton aria-hidden="true" className="h-3.5 w-10 rounded-md" />
            <Skeleton aria-hidden="true" className="h-3.5 w-14 rounded-md" />
          </div>
          {Array.from({ length: 7 }, (_, index) => (
            <div
              key={index}
              className="grid grid-cols-[2fr_1fr_72px_88px] items-center gap-3 border-b border-border/60 px-4 py-3 last:border-b-0"
            >
              <Skeleton aria-hidden="true" className="h-3.5 w-5/6 rounded-md" />
              <Skeleton aria-hidden="true" className="h-3.5 w-3/4 rounded-md" />
              <Skeleton aria-hidden="true" className="h-3.5 w-12 rounded-md" />
              <Skeleton aria-hidden="true" className="h-5 w-16 rounded-full" />
            </div>
          ))}
        </div>
      </div>

      {/* Right detail pane */}
      <aside
        aria-hidden="true"
        className="hidden w-80 shrink-0 flex-col gap-3 border-l border-border bg-card p-4 xl:flex"
      >
        <Skeleton aria-hidden="true" className="h-6 w-3/4 rounded-md" />
        <Skeleton aria-hidden="true" className="h-3.5 w-1/2 rounded-md" />
        <div className="flex gap-2 py-1">
          <Skeleton aria-hidden="true" className="h-6 w-16 rounded-full" />
          <Skeleton aria-hidden="true" className="h-6 w-20 rounded-full" />
        </div>
        <div className="flex flex-col gap-2 pt-2">
          <Skeleton aria-hidden="true" className="h-3.5 w-full rounded-md" />
          <Skeleton aria-hidden="true" className="h-3.5 w-11/12 rounded-md" />
          <Skeleton aria-hidden="true" className="h-3.5 w-4/5 rounded-md" />
          <Skeleton aria-hidden="true" className="h-3.5 w-2/3 rounded-md" />
        </div>
      </aside>
    </section>
  );
}

/** 3-column 2:1 card gallery skeleton (plugin-neutral gallery layout preset). */
function GalleryGridWorkspaceSkeleton({ statusText }: { readonly statusText: string }): React.JSX.Element {
  return (
    <section
      className="flex min-h-0 flex-1 flex-col gap-5 bg-background p-6 text-foreground"
      role="status"
      aria-busy="true"
    >
      <span className="sr-only">{statusText}</span>

      <div aria-hidden="true" className="flex items-center justify-between gap-4 rounded-2xl border border-border bg-card px-4 py-3">
        <div className="flex items-center gap-3">
          <Skeleton aria-hidden="true" className="h-6 w-32 rounded-md" />
          <Skeleton aria-hidden="true" className="h-7 w-52 rounded-full" />
        </div>
        <Skeleton aria-hidden="true" className="h-8 w-24 rounded-full" />
      </div>

      <div aria-hidden="true" className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {Array.from({ length: 6 }, (_, index) => (
          <div key={index} className="flex flex-col overflow-hidden rounded-2xl border border-border bg-card">
            <Skeleton aria-hidden="true" className="aspect-[2/1] w-full rounded-none" />
            <div className="flex flex-col gap-2 p-3.5">
              <Skeleton aria-hidden="true" className="h-4 w-2/3 rounded-md" />
              <Skeleton aria-hidden="true" className="h-3 w-2/5 rounded-md" />
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}

/** Generic 2-pane workspace shell skeleton (sidebar + header + content cards). */
function GenericWorkspaceShellSkeleton({ statusText }: { readonly statusText: string }): React.JSX.Element {
  return (
    <section
      className="flex min-h-0 flex-1 flex-col bg-background text-foreground"
      role="status"
      aria-busy="true"
    >
      <span className="sr-only">{statusText}</span>

      <div
        aria-hidden="true"
        className="flex h-11 shrink-0 items-center justify-between border-b border-border bg-card px-4"
      >
        <div className="flex items-center gap-2.5">
          <Skeleton aria-hidden="true" className="h-4 w-28 rounded-md" />
          <Skeleton aria-hidden="true" className="h-6 w-40 rounded-full" />
        </div>
        <div className="flex items-center gap-2">
          <Skeleton aria-hidden="true" className="h-7 w-20 rounded-full" />
          <Skeleton aria-hidden="true" className="size-7 rounded-full" />
        </div>
      </div>

      <div aria-hidden="true" className="flex min-h-0 flex-1">
        <aside className="hidden w-56 shrink-0 flex-col gap-1.5 border-r border-border bg-sidebar p-3 sm:flex">
          <div className="flex flex-col gap-1 rounded-xl border border-border bg-card p-1.5">
            {Array.from({ length: 6 }, (_, index) => (
              <SidebarMenuSkeleton key={index} showIcon aria-hidden="true" />
            ))}
          </div>
        </aside>
        <div className="grid min-w-0 flex-1 content-start gap-4 p-5 md:grid-cols-2">
          {Array.from({ length: 4 }, (_, index) => (
            <div key={index} className="flex flex-col gap-2.5 rounded-2xl border border-border bg-card p-4">
              <Skeleton aria-hidden="true" className="h-5 w-1/2 rounded-md" />
              <Skeleton aria-hidden="true" className="h-3.5 w-full rounded-md" />
              <Skeleton aria-hidden="true" className="h-3.5 w-4/5 rounded-md" />
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}

/** Shown while a plugin's editor / sessionOwner scope finishes preparing. */
export function PluginSessionOwnerSkeleton({ editor }: { readonly editor: boolean }): React.JSX.Element {
  const statusText = editor ? "正在准备写作文件拥有者…" : "正在准备插件运行时…";
  return editor
    ? <SplitEditorWorkspaceSkeleton statusText={statusText} />
    : <GenericWorkspaceShellSkeleton statusText={statusText} />;
}

/** Shown while a deferred plugin view activates on demand. Strictly plugin-neutral. */
export function DeferredPluginViewSkeleton({ view }: { readonly view: DeferredPluginView }): React.JSX.Element {
  const statusText = `正在载入「${view.title}」…`;
  switch (resolveDeferredPreset(view)) {
    case "editor":
      return <SplitEditorWorkspaceSkeleton statusText={statusText} />;
    case "reader":
      return <ThreePaneTableWorkspaceSkeleton statusText={statusText} />;
    case "gallery":
      return <GalleryGridWorkspaceSkeleton statusText={statusText} />;
    case "document":
      return <NotesWorkspaceSkeleton statusText={statusText} />;
    case "shell":
      return <GenericWorkspaceShellSkeleton statusText={statusText} />;
  }
}

/** Matches PluginHubWorkspace (312px left plugin list + right detail hero & tabs/prose). */
export function PluginHubWorkspaceSkeleton(): React.JSX.Element {
  return (
    <section
      className="grid min-h-0 flex-1 grid-cols-1 bg-background text-foreground md:grid-cols-[312px_minmax(0,1fr)]"
      role="status"
      aria-busy="true"
    >
      <span className="sr-only">正在载入插件中心…</span>

      {/* Left 312px list column */}
      <aside
        aria-hidden="true"
        className="flex flex-col gap-3 border-r border-border bg-sidebar p-4"
      >
        <div className="flex items-center justify-between">
          <Skeleton aria-hidden="true" className="h-5 w-24 rounded-md" />
          <Skeleton aria-hidden="true" className="h-6 w-16 rounded-full" />
        </div>
        <div className="rounded-xl border border-border bg-card p-1.5">
          <Skeleton aria-hidden="true" className="h-7 w-full rounded-lg" />
        </div>
        <div className="flex flex-col gap-2">
          {Array.from({ length: 6 }, (_, index) => (
            <div key={index} className="flex items-start gap-3 rounded-xl border border-border bg-card p-3">
              <Skeleton aria-hidden="true" className="size-9 shrink-0 rounded-lg" />
              <div className="flex min-w-0 flex-1 flex-col gap-1.5">
                <div className="flex items-center justify-between gap-2">
                  <Skeleton aria-hidden="true" className="h-4 w-28 rounded-md" />
                  <Skeleton aria-hidden="true" className="h-3.5 w-10 rounded-full" />
                </div>
                <Skeleton aria-hidden="true" className="h-3 w-full rounded-md" />
                <div className="flex items-center justify-between gap-2 pt-0.5">
                  <Skeleton aria-hidden="true" className="h-3 w-20 rounded-md" />
                  <Skeleton aria-hidden="true" className="h-5 w-12 rounded-full" />
                </div>
              </div>
            </div>
          ))}
        </div>
      </aside>

      {/* Right detail pane */}
      <div aria-hidden="true" className="flex min-w-0 flex-col gap-5 p-6">
        <div className="flex flex-col gap-5 rounded-2xl border border-border bg-card p-6">
          <div className="flex flex-wrap items-start gap-4">
            <Skeleton aria-hidden="true" className="size-14 shrink-0 rounded-xl" />
            <div className="flex min-w-0 flex-1 flex-col gap-2">
              <Skeleton aria-hidden="true" className="h-6 w-48 rounded-md" />
              <Skeleton aria-hidden="true" className="h-3.5 w-64 rounded-md" />
              <div className="flex items-center gap-2 pt-1">
                <Skeleton aria-hidden="true" className="h-7 w-20 rounded-full" />
                <Skeleton aria-hidden="true" className="h-7 w-20 rounded-full" />
              </div>
            </div>
          </div>

          <div className="flex items-center gap-3 border-b border-border pb-3">
            <Skeleton aria-hidden="true" className="h-6 w-16 rounded-full" />
            <Skeleton aria-hidden="true" className="h-6 w-20 rounded-full" />
            <Skeleton aria-hidden="true" className="h-6 w-16 rounded-full" />
          </div>

          <div className="flex flex-col gap-2.5">
            <Skeleton aria-hidden="true" className="h-5 w-36 rounded-md" />
            <Skeleton aria-hidden="true" className="h-3.5 w-full rounded-md" />
            <Skeleton aria-hidden="true" className="h-3.5 w-11/12 rounded-md" />
            <Skeleton aria-hidden="true" className="h-3.5 w-3/4 rounded-md" />
          </div>
          <div className="flex flex-col gap-2.5 pt-2">
            <Skeleton aria-hidden="true" className="h-5 w-28 rounded-md" />
            <Skeleton aria-hidden="true" className="h-3.5 w-full rounded-md" />
            <Skeleton aria-hidden="true" className="h-3.5 w-5/6 rounded-md" />
          </div>
        </div>
      </div>
    </section>
  );
}

/** Matches SettingsWorkspace (190px left nav + right max-w-[980px] grouped setting rows). */
export function SettingsWorkspaceSkeleton(): React.JSX.Element {
  return (
    <section
      className="grid min-h-0 flex-1 grid-cols-1 bg-background text-foreground md:grid-cols-[190px_minmax(0,1fr)]"
      role="status"
      aria-busy="true"
    >
      <span className="sr-only">正在载入设置…</span>

      {/* Left 190px nav */}
      <aside
        aria-hidden="true"
        className="flex flex-col gap-3 border-r border-border bg-sidebar p-3.5"
      >
        <Skeleton aria-hidden="true" className="h-5 w-16 rounded-md" />
        <div className="rounded-xl border border-border bg-card p-1">
          <Skeleton aria-hidden="true" className="h-7 w-full rounded-lg" />
        </div>
        <div className="flex flex-col gap-1">
          {Array.from({ length: 7 }, (_, index) => (
            <SidebarMenuSkeleton key={index} showIcon aria-hidden="true" />
          ))}
        </div>
      </aside>

      {/* Right grouped setting rows */}
      <div aria-hidden="true" className="min-w-0 flex-1 overflow-auto p-6">
        <div className="mx-auto flex w-full max-w-[980px] flex-col gap-5">
          <div className="flex flex-col gap-2">
            <Skeleton aria-hidden="true" className="h-6 w-36 rounded-md" />
            <Skeleton aria-hidden="true" className="h-3.5 w-72 rounded-md" />
          </div>

          {Array.from({ length: 2 }, (_, groupIndex) => (
            <div key={groupIndex} className="flex flex-col divide-y divide-border rounded-2xl border border-border bg-card">
              {Array.from({ length: 3 }, (_, rowIndex) => (
                <div key={rowIndex} className="flex items-center justify-between gap-4 px-5 py-4">
                  <div className="flex min-w-0 flex-1 flex-col gap-2">
                    <Skeleton aria-hidden="true" className="h-4 w-40 rounded-md" />
                    <Skeleton aria-hidden="true" className="h-3 w-72 max-w-full rounded-md" />
                  </div>
                  <Skeleton aria-hidden="true" className="h-7 w-24 shrink-0 rounded-full" />
                </div>
              ))}
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}

/** Matches AiProviderSettings dialog frame: header + 2 provider cards + routing block. */
export function AiProviderSettingsDialogSkeleton(): React.JSX.Element {
  return (
    <div className="api-settings-backdrop">
      <div
        className="api-settings-dialog settings-api-dialog flex flex-col gap-4 p-5"
        role="status"
        aria-busy="true"
      >
        <span className="sr-only">正在读取 AI API 设置…</span>

        {/* Dialog header */}
        <div aria-hidden="true" className="flex items-center justify-between border-b border-border pb-3.5">
          <div className="flex items-center gap-3">
            <Skeleton aria-hidden="true" className="size-9 rounded-xl" />
            <div className="flex flex-col gap-1.5">
              <Skeleton aria-hidden="true" className="h-5 w-40 rounded-md" />
              <Skeleton aria-hidden="true" className="h-3 w-64 rounded-md" />
            </div>
          </div>
          <Skeleton aria-hidden="true" className="size-8 rounded-full" />
        </div>

        {/* Provider cards */}
        <div aria-hidden="true" className="grid gap-4 md:grid-cols-2">
          {Array.from({ length: 2 }, (_, index) => (
            <div key={index} className="flex flex-col gap-3 rounded-2xl border border-border bg-card p-4">
              <div className="flex items-center justify-between">
                <Skeleton aria-hidden="true" className="h-4 w-32 rounded-md" />
                <Skeleton aria-hidden="true" className="h-5 w-14 rounded-full" />
              </div>
              <Skeleton aria-hidden="true" className="h-9 w-full rounded-xl" />
              <div className="flex flex-col gap-2 pt-1">
                <Skeleton aria-hidden="true" className="h-3.5 w-full rounded-md" />
                <Skeleton aria-hidden="true" className="h-3.5 w-4/5 rounded-md" />
              </div>
              <div className="flex gap-1.5 pt-1">
                <Skeleton aria-hidden="true" className="h-5 w-16 rounded-full" />
                <Skeleton aria-hidden="true" className="h-5 w-20 rounded-full" />
                <Skeleton aria-hidden="true" className="h-5 w-14 rounded-full" />
              </div>
            </div>
          ))}
        </div>

        {/* Model routing block */}
        <div aria-hidden="true" className="flex flex-col gap-3 rounded-2xl border border-border bg-card p-4">
          <Skeleton aria-hidden="true" className="h-4 w-28 rounded-md" />
          <div className="grid gap-2.5 sm:grid-cols-2">
            {Array.from({ length: 4 }, (_, index) => (
              <div key={index} className="flex items-center justify-between gap-3 rounded-xl border border-border px-3 py-2.5">
                <Skeleton aria-hidden="true" className="h-3.5 w-24 rounded-md" />
                <Skeleton aria-hidden="true" className="h-6 w-32 rounded-full" />
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
