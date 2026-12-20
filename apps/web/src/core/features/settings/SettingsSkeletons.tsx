import { Skeleton } from "../../public/ui";

export function SettingRowSkeleton({
  titleWidth = "w-36",
  descriptionWidth = "w-64",
  control = "button",
}: {
  readonly titleWidth?: string;
  readonly descriptionWidth?: string | null;
  readonly control?: "button" | "switch" | "switch-action" | "input" | "select";
}): React.JSX.Element {
  return (
    <div className="setting-row" aria-hidden="true">
      <div className="setting-copy space-y-2">
        <Skeleton aria-hidden="true" className={`h-4 rounded-md ${titleWidth}`} />
        {descriptionWidth !== null && (
          <Skeleton aria-hidden="true" className={`h-3.5 max-w-full rounded-md ${descriptionWidth}`} />
        )}
      </div>
      <div className="setting-control">
        {control === "switch" && (
          <Skeleton aria-hidden="true" className="h-[22px] w-9 rounded-full" />
        )}
        {control === "switch-action" && (
          <>
            <Skeleton aria-hidden="true" className="h-[22px] w-9 rounded-full" />
            <Skeleton aria-hidden="true" className="size-7 rounded-lg" />
          </>
        )}
        {control === "button" && (
          <Skeleton aria-hidden="true" className="h-8 w-20 rounded-[10px]" />
        )}
        {control === "input" && (
          <Skeleton aria-hidden="true" className="h-9 w-40 rounded-[9px]" />
        )}
        {control === "select" && (
          <Skeleton aria-hidden="true" className="h-9 w-36 rounded-[10px]" />
        )}
      </div>
    </div>
  );
}

export function ServicesSettingsSkeleton(): React.JSX.Element {
  return (
    <div role="status" aria-busy="true" className="space-y-10">
      <span className="sr-only">正在读取服务设置…</span>
      <section className="settings-section" aria-hidden="true">
        <Skeleton aria-hidden="true" className="mb-4 h-4 w-36 rounded-md bg-foreground/[0.07] dark:bg-muted" />
        <div className="setting-group">
          <SettingRowSkeleton titleWidth="w-28" descriptionWidth="w-72" control="button" />
          <SettingRowSkeleton titleWidth="w-32" descriptionWidth="w-60" control="select" />
          <SettingRowSkeleton titleWidth="w-24" descriptionWidth="w-64" control="input" />
          <SettingRowSkeleton titleWidth="w-36" descriptionWidth="w-56" control="switch" />
          <SettingRowSkeleton titleWidth="w-28" descriptionWidth="w-52" control="button" />
        </div>
      </section>
      <section className="settings-section" aria-hidden="true">
        <Skeleton aria-hidden="true" className="mb-4 h-4 w-32 rounded-md bg-foreground/[0.07] dark:bg-muted" />
        <div className="setting-group">
          <SettingRowSkeleton titleWidth="w-32" descriptionWidth="w-72" control="switch" />
          <SettingRowSkeleton titleWidth="w-24" descriptionWidth="w-48" control="button" />
        </div>
      </section>
    </div>
  );
}

export function LocalStorageSettingsSkeleton(): React.JSX.Element {
  return (
    <section className="settings-card local-storage-settings" role="status" aria-busy="true">
      <span className="sr-only">正在读取本地存储…</span>
      <div aria-hidden="true">
        <div className="space-y-2.5">
          <Skeleton aria-hidden="true" className="h-6 w-28 rounded-md bg-foreground/[0.07] dark:bg-muted" />
          <Skeleton aria-hidden="true" className="h-4 w-80 max-w-full rounded-md bg-foreground/[0.07] dark:bg-muted" />
        </div>
        <section className="settings-storage-overview">
          <Skeleton aria-hidden="true" className="mb-2.5 h-4 w-24 rounded-md bg-foreground/[0.07] dark:bg-muted" />
          <Skeleton aria-hidden="true" className="h-3.5 w-64 max-w-full rounded-md bg-foreground/[0.07] dark:bg-muted" />
          <div className="settings-storage-total">
            <div className="settings-storage-summary">
              <Skeleton aria-hidden="true" className="h-5 w-36 rounded-md bg-foreground/[0.07] dark:bg-muted" />
              <Skeleton aria-hidden="true" className="h-4 w-44 rounded-md bg-foreground/[0.07] dark:bg-muted" />
            </div>
            <Skeleton aria-hidden="true" className="h-8 w-16 rounded-[10px] bg-foreground/[0.07] dark:bg-muted" />
          </div>
          <Skeleton aria-hidden="true" className="h-7 w-full rounded-[10px] bg-foreground/[0.07] dark:bg-muted" />
          <div className="settings-storage-legend">
            {[0, 1, 2, 3].map(index => (
              <div key={index}>
                <span>
                  <Skeleton aria-hidden="true" className="size-2.5 rounded-full bg-foreground/[0.07] dark:bg-muted" />
                  <Skeleton aria-hidden="true" className="h-3.5 w-16 rounded-md bg-foreground/[0.07] dark:bg-muted" />
                </span>
                <Skeleton aria-hidden="true" className="h-3.5 w-14 rounded-md bg-foreground/[0.07] dark:bg-muted" />
              </div>
            ))}
          </div>
        </section>
        <div className="setting-group">
          <SettingRowSkeleton titleWidth="w-36" descriptionWidth="w-64" control="button" />
        </div>
        <div className="settings-panel-gap">
          <div className="setting-group">
            <SettingRowSkeleton titleWidth="w-32" descriptionWidth="w-60" control="button" />
            <SettingRowSkeleton titleWidth="w-40" descriptionWidth="w-72" control="button" />
            <SettingRowSkeleton titleWidth="w-44" descriptionWidth="w-56" control="switch" />
          </div>
        </div>
      </div>
    </section>
  );
}

export function PluginSettingsDirectorySkeleton(): React.JSX.Element {
  return (
    <div role="status" aria-busy="true" className="space-y-10">
      <span className="sr-only">正在读取插件配置…</span>
      {[0, 1].map(section => (
        <section className="settings-section" key={section} aria-hidden="true">
          <div className="mb-3.5 flex items-center gap-2.5">
            <Skeleton aria-hidden="true" className="h-4 w-28 rounded-md bg-foreground/[0.07] dark:bg-muted" />
            <Skeleton aria-hidden="true" className="h-3.5 w-36 rounded-md bg-foreground/[0.07] dark:bg-muted" />
          </div>
          <div className="setting-group">
            <SettingRowSkeleton titleWidth="w-32" descriptionWidth="w-64" control="switch" />
            <SettingRowSkeleton titleWidth="w-36" descriptionWidth="w-52" control="input" />
          </div>
        </section>
      ))}
    </div>
  );
}

export function PluginListDetailSkeleton({
  statusText,
}: {
  readonly statusText: string;
}): React.JSX.Element {
  return (
    <div className="plugin-settings-layout" role="status" aria-busy="true">
      <span className="sr-only">{statusText}</span>
      <div className="plugin-settings-list" aria-hidden="true">
        {[
          { name: "w-28", note: "w-24" },
          { name: "w-32", note: "w-28" },
          { name: "w-24", note: "w-20" },
          { name: "w-36", note: "w-24" },
          { name: "w-28", note: "w-28" },
        ].map((row, index) => (
          <div key={index} className="plugin-settings-item">
            <Skeleton aria-hidden="true" className="size-[22px] shrink-0 rounded-md" />
            <span className="flex-1 space-y-2">
              <Skeleton aria-hidden="true" className={`h-4 rounded-md ${row.name}`} />
              <Skeleton aria-hidden="true" className={`h-3 rounded-md ${row.note}`} />
            </span>
          </div>
        ))}
      </div>
      <section className="plugin-settings-detail" aria-hidden="true">
        <header>
          <Skeleton aria-hidden="true" className="size-[30px] shrink-0 rounded-lg" />
          <div className="flex-1 space-y-2">
            <Skeleton aria-hidden="true" className="h-5 w-40 rounded-md" />
            <Skeleton aria-hidden="true" className="h-3.5 w-48 rounded-md" />
          </div>
        </header>
        <div className="mt-4 space-y-2">
          <Skeleton aria-hidden="true" className="h-3.5 w-full rounded-md" />
          <Skeleton aria-hidden="true" className="h-3.5 w-4/5 rounded-md" />
        </div>
        <div className="plugin-settings-actions">
          <Skeleton aria-hidden="true" className="h-8 w-20 rounded-[10px]" />
          <Skeleton aria-hidden="true" className="h-8 w-16 rounded-[10px]" />
        </div>
        <dl>
          {[
            { label: "w-12", value: "w-24" },
            { label: "w-14", value: "w-36" },
            { label: "w-14", value: "w-20" },
            { label: "w-14", value: "w-28" },
            { label: "w-14", value: "w-44" },
          ].map((entry, index) => (
            <div key={index}>
              <dt><Skeleton aria-hidden="true" className={`h-3.5 rounded-md ${entry.label}`} /></dt>
              <dd><Skeleton aria-hidden="true" className={`h-3.5 rounded-md ${entry.value}`} /></dd>
            </div>
          ))}
        </dl>
      </section>
    </div>
  );
}
