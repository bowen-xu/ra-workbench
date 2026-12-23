import {memo, useCallback, useEffect, useMemo, useRef, useState} from "react";
import ReactMarkdown from "react-markdown";
import {MenuItem} from "@ariakit/react";
import {DialogHeading} from "@ariakit/react";
import {
  AlertCircle, ArrowUp, BookMarked, ChevronDown, CircleDot, Copy, Download, ExternalLink, FileText, Filter, Globe,
  MoreHorizontal, Package, Puzzle, RefreshCw, RotateCcw, Scale, Search, Settings, X,
} from "lucide-react";
import {SearchablePickerPanel} from "@research-assistant/common-components/picker";
import {ActionMenu} from "../../components/ActionMenu";
import {ControlHint} from "../../components/ControlHint";
import {Dialog} from "../../components/overlay/OverlayDialog";
import {Skeleton} from "../../public/ui";
import {notify} from "../../services/notifications";
import type {ManagedPluginView, PluginChangeView, PluginManagementViewGateway, PluginResourceLinkKind} from "./PluginManagementSettings";
import type {PluginMarketItemView, PluginMarketVersionView, PluginMarketView} from "./PluginMarketSettings";
import "./PluginHubWorkspace.css";

type DetailTab = "overview" | "changelog" | "dependencies";
type IconTone = "sage" | "ochre" | "terracotta" | "slate" | "teal" | "stone";

const TONES: readonly IconTone[] = ["sage", "ochre", "terracotta", "slate", "teal", "stone"];
const STATUS_LABELS: Readonly<Record<ManagedPluginView["runtime"], string>> = {
  active: "运行中",
  standby: "按需就绪",
  disabled: "已禁用",
  blocked: "加载受阻",
  restart: "待重启",
  loading: "加载中",
};

function toneForId(id: string): IconTone {
  let hash = 0;
  for (let i = 0; i < id.length; i += 1) hash = (hash * 31 + id.charCodeAt(i)) >>> 0;
  return TONES[hash % TONES.length]!;
}

function formatBytes(bytes: number): string {
  return bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

function summarizeBrought(installed: readonly ManagedPluginView[], enabled: readonly ManagedPluginView[]): string {
  return [
    ...(installed.length > 0 ? [`同时安装依赖：${installed.map(item => `${item.name} ${item.version}`).join("、")}`] : []),
    ...(enabled.length > 0 ? [`同时启用依赖：${enabled.map(item => item.name).join("、")}`] : []),
  ].join("；");
}

function renderResourceIcon(kind?: PluginResourceLinkKind): React.JSX.Element {
  switch (kind) {
    case "repository": return <BookMarked size={13} aria-hidden="true" />;
    case "issues": return <CircleDot size={13} aria-hidden="true" />;
    case "license": return <Scale size={13} aria-hidden="true" />;
    case "website": return <Globe size={13} aria-hidden="true" />;
    case "documentation": return <FileText size={13} aria-hidden="true" />;
    default: return <ExternalLink size={13} aria-hidden="true" />;
  }
}

function parseDependencyId(entry: string): string {
  return entry.split(/[\s·（(]/u)[0]?.trim() ?? entry.trim();
}

function isOptionalDependency(entry: string): boolean {
  return /可选|optional/iu.test(entry);
}

interface UnifiedPluginEntry {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly installed?: ManagedPluginView;
  readonly market?: PluginMarketItemView;
  readonly latestMarketVersion?: PluginMarketVersionView;
  readonly hasUpdate: boolean;
}

export const PluginHubWorkspace = memo(function PluginHubWorkspace({
  gateway,
  active = true,
  preview = false,
  onRestart,
  onOpenPluginSettings,
}: {
  readonly gateway?: PluginManagementViewGateway;
  readonly active?: boolean;
  readonly preview?: boolean;
  readonly onRestart?: () => Promise<void> | void;
  readonly onOpenPluginSettings?: (pluginId: string) => void;
}): React.JSX.Element {
  const [plugins, setPlugins] = useState<readonly ManagedPluginView[]>([]);
  const [market, setMarket] = useState<PluginMarketView>();
  const [selectedId, setSelectedId] = useState<string>();
  const [query, setQuery] = useState("");
  const [tab, setTab] = useState<DetailTab>("overview");
  const [loading, setLoading] = useState(Boolean(gateway));
  const [restarting, setRestarting] = useState(false);
  const [busyIds, setBusyIds] = useState<ReadonlySet<string>>(() => new Set());
  const [removing, setRemoving] = useState<{readonly target: ManagedPluginView; readonly dependents: readonly ManagedPluginView[]}>();
  const [versionPickerEntry, setVersionPickerEntry] = useState<UnifiedPluginEntry>();
  const [disableImpact, setDisableImpact] = useState<{readonly target: ManagedPluginView; readonly dependents: readonly ManagedPluginView[]}>();
  const searchRef = useRef<HTMLInputElement>(null);
  const generation = useRef(0);
  const busyIdsRef = useRef<Set<string>>(new Set());
  const mutationQueueRef = useRef<Promise<void>>(Promise.resolve());
  const anyBusy = busyIds.size > 0;
  const isEntryBusy = (id?: string): boolean => id !== undefined && (busyIds.has(id) || busyIds.has("__update_all__"));

  const refreshAll = useCallback(async (showToast = false): Promise<void> => {
    if (!gateway) return;
    const current = ++generation.current;
    setLoading(true);
    try {
      const [installedList, marketData] = await Promise.all([
        gateway.list(),
        gateway.market ? gateway.market.list().catch(() => undefined) : Promise.resolve(undefined),
      ]);
      if (current !== generation.current) return;
      setPlugins(installedList);
      if (marketData !== undefined) setMarket(marketData);
      if (showToast) notify.success("插件列表与市场目录已刷新");
    } catch (reason) {
      if (current === generation.current) {
        notify.error(reason instanceof Error ? reason.message : String(reason));
      }
    } finally {
      if (current === generation.current) setLoading(false);
    }
  }, [gateway]);

  useEffect(() => {
    if (!active || !gateway) return;
    void refreshAll(false);
    const unsubscribe = gateway.subscribe?.(() => {void refreshAll(false);});
    return () => {
      generation.current += 1;
      unsubscribe?.();
    };
  }, [active, gateway, refreshAll]);

  const entries = useMemo<readonly UnifiedPluginEntry[]>(() => {
    const byId = new Map<string, UnifiedPluginEntry>();
    for (const item of plugins) {
      byId.set(item.id, {
        id: item.id,
        name: item.name,
        description: item.description,
        installed: item,
        hasUpdate: false,
      });
    }
    for (const item of market?.plugins ?? []) {
      const existing = byId.get(item.id);
      const latest = item.versions[0];
      const hasUpdate = latest?.relation === "update" || latest?.relation === "rebuilt";
      byId.set(item.id, {
        id: item.id,
        name: existing?.name ?? item.name,
        description: existing?.description || item.description,
        ...(existing?.installed ? {installed: existing.installed} : {}),
        market: item,
        ...(latest ? {latestMarketVersion: latest} : {}),
        hasUpdate,
      });
    }
    return [...byId.values()];
  }, [plugins, market]);

  // Reverse dependency lookup among currently enabled plugins
  const dependentsById = useMemo(() => {
    const map = new Map<string, ManagedPluginView[]>();
    for (const plugin of plugins) {
      for (const dep of plugin.dependencies) {
        if (isOptionalDependency(dep)) continue;
        const targetId = parseDependencyId(dep);
        if (!targetId) continue;
        const list = map.get(targetId) ?? [];
        list.push(plugin);
        map.set(targetId, list);
      }
    }
    return map;
  }, [plugins]);

  const parsedSearch = useMemo(() => {
    const tokens = query.trim().split(/\s+/u).filter(Boolean);
    const directives = new Set<string>();
    const words: string[] = [];
    for (const token of tokens) {
      if (token.startsWith("@")) directives.add(token.toLowerCase());
      else words.push(token.toLowerCase());
    }
    return {directives, words};
  }, [query]);

  const isSearching = query.trim().length > 0;

  const searchResults = useMemo(() => {
    if (!isSearching) return [];
    const {directives, words} = parsedSearch;
    return entries.filter(entry => {
      if (words.length > 0) {
        const haystack = `${entry.name} ${entry.id} ${entry.description}`.toLowerCase();
        if (!words.every(word => haystack.includes(word))) return false;
      }
      if (directives.has("@installed") && !entry.installed) return false;
      if (directives.has("@enabled") && !entry.installed?.enabled) return false;
      if (directives.has("@disabled") && (!entry.installed || entry.installed.enabled)) return false;
      if (directives.has("@updates") && !entry.hasUpdate) return false;
      if (directives.has("@blocked") && entry.installed?.runtime !== "blocked") return false;
      if (directives.has("@restart") && entry.installed?.runtime !== "restart" && !entry.installed?.pendingRemoval) return false;
      if (directives.has("@market") && !entry.market) return false;
      return true;
    }).sort((a, b) => Number(b.hasUpdate) - Number(a.hasUpdate) || Number(Boolean(b.installed)) - Number(Boolean(a.installed)));
  }, [entries, parsedSearch, isSearching]);

  // Default (non-search) view: single flat list — needs restart at top, then updatable, then enabled, then disabled at bottom.
  const installedList = useMemo(
    () => entries
      .filter(entry => entry.installed !== undefined)
      .sort((a, b) => {
        const rank = (e: UnifiedPluginEntry): number => {
          if (e.installed?.runtime === "restart" || e.installed?.pendingRemoval) return 0;
          if (e.hasUpdate) return 1;
          if (e.installed?.enabled && e.installed.runtime !== "blocked") return 2;
          return 3;
        };
        return rank(a) - rank(b);
      }),
    [entries],
  );

  const totalUpdatesCount = useMemo(() => installedList.filter(entry => entry.hasUpdate).length, [installedList]);

  const selected = useMemo(
    () => (isSearching ? searchResults.find(entry => entry.id === selectedId) : undefined)
      ?? entries.find(entry => entry.id === selectedId)
      ?? (isSearching ? searchResults[0] : installedList[0]),
    [isSearching, searchResults, entries, selectedId, installedList],
  );

  const selectedVersion = useMemo(() => selected?.market?.versions[0], [selected]);

  const runAction = async (
    id: string,
    task: () => Promise<void>,
    options: {readonly serialize?: boolean; readonly refresh?: boolean} = {},
  ): Promise<void> => {
    if (!gateway || busyIdsRef.current.has(id)) return;
    const {serialize = true, refresh = true} = options;
    busyIdsRef.current.add(id);
    setBusyIds(new Set(busyIdsRef.current));

    const execute = async (): Promise<void> => {
      try {
        await task();
        if (refresh) await refreshAll(false);
      } catch (reason) {
        notify.error(reason instanceof Error ? reason.message : String(reason));
      } finally {
        busyIdsRef.current.delete(id);
        setBusyIds(new Set(busyIdsRef.current));
      }
    };

    if (!serialize) {
      await execute();
      return;
    }
    const next = mutationQueueRef.current.then(execute, execute);
    mutationQueueRef.current = next.catch(() => undefined);
    await next;
  };

  const handleInstallMarket = async (entry: UnifiedPluginEntry, version: PluginMarketVersionView, enableAfterInstall: boolean): Promise<void> => {
    if (!gateway?.market) return;
    await runAction(entry.id, async () => {
      const change: PluginChangeView = await gateway.market!.install(entry.id, version.version);
      let finalChange = change;
      if (enableAfterInstall && !change.plugin.enabled) {
        finalChange = await gateway.setEnabled(entry.id, true);
      }
      setSelectedId(entry.id);
      const along = summarizeBrought(finalChange.installed, finalChange.enabled);
      notify.success(
        `${entry.name} ${version.version} 已${version.relation === "update" ? "更新" : "安装"}${enableAfterInstall ? "并启用" : ""}${along ? `（${along}）` : ""}，重启工作台后生效`,
      );
    });
  };

  const handleToggleEnabled = async (plugin: ManagedPluginView): Promise<void> => {
    if (!gateway) return;
    if (plugin.enabled) {
      const activeDependents = (dependentsById.get(plugin.id) ?? []).filter(item => item.enabled && item.id !== plugin.id);
      if (activeDependents.length > 0) {
        setDisableImpact({target: plugin, dependents: activeDependents});
        return;
      }
    }
    await runAction(plugin.id, async () => {
      const change = await gateway.setEnabled(plugin.id, !plugin.enabled);
      const along = summarizeBrought(change.installed, change.enabled);
      notify.success(`${plugin.name} 已${!plugin.enabled ? "启用" : "禁用"}${along ? `（${along}）` : ""}，重启工作台后生效`);
    });
  };

  const handleConfirmCascadeDisable = async (): Promise<void> => {
    if (!gateway || !disableImpact) return;
    const {target, dependents} = disableImpact;
    setDisableImpact(undefined);
    await runAction(target.id, async () => {
      for (const dep of dependents) {
        await gateway.setEnabled(dep.id, false);
        await gateway.list();
      }
      await gateway.setEnabled(target.id, false);
      notify.success(`已一并禁用 ${target.name} 及 ${dependents.length} 个受影响插件，重启工作台后生效`);
    });
  };

  const executeUninstall = async (target: ManagedPluginView, dependents: readonly ManagedPluginView[]): Promise<void> => {
    if (!gateway) return;
    await runAction(target.id, async () => {
      for (const dep of dependents) {
        await gateway.uninstall(dep.id);
        await gateway.list();
      }
      await gateway.uninstall(target.id);
      notify.success(
        dependents.length > 0
          ? `已一并安排卸载 ${target.name} 及 ${dependents.length} 个依赖它的插件，重启工作台后生效`
          : `${target.name} 已安排卸载，重启工作台后生效`,
      );
    });
  };

  const handleRequestUninstall = (plugin: ManagedPluginView): void => {
    const installedDependents = (dependentsById.get(plugin.id) ?? []).filter(item => item.id !== plugin.id);
    if (installedDependents.length === 0) {
      void executeUninstall(plugin, []);
      return;
    }
    setRemoving({target: plugin, dependents: installedDependents});
  };

  const handleConfirmUninstall = async (): Promise<void> => {
    if (!removing) return;
    const {target, dependents} = removing;
    setRemoving(undefined);
    await executeUninstall(target, dependents);
  };

  const handleImportPackage = async (): Promise<void> => {
    if (!gateway) return;
    await runAction("__import__", async () => {
      const change = await gateway.importPackage();
      if (!change) return;
      setSelectedId(change.plugin.id);
      setQuery("");
      notify.success(`${change.plugin.name} 已导入（默认禁用），启用并重启工作台后生效`);
    });
  };

  const handleExportPackage = async (plugin: ManagedPluginView): Promise<void> => {
    if (!gateway) return;
    if (!gateway.exportPackage) {
      notify.info(`当前运行环境暂未接入 ${plugin.name} 的插件包导出能力`);
      return;
    }
    await runAction(plugin.id, async () => {
      const destination = await gateway.exportPackage!(plugin.id);
      if (!destination) return;
      notify.success(`已导出 ${plugin.name} 插件包至 ${destination}`);
    }, {serialize: false, refresh: false});
  };

  const handleUpdateAll = async (): Promise<void> => {
    if (!gateway?.market) return;
    const targets = entries.filter(entry => entry.hasUpdate && entry.latestMarketVersion);
    if (targets.length === 0) return;
    await runAction("__update_all__", async () => {
      for (const entry of targets) {
        await gateway.market!.install(entry.id, entry.latestMarketVersion!.version);
      }
      notify.success(`已更新 ${targets.length} 个插件，重启工作台后生效`);
    });
  };

  const handleRestartClick = (): void => {
    if (restarting) return;
    if (onRestart) {
      setRestarting(true);
      notify.info("正在重启工作台以应用插件变更…");
      void Promise.resolve(onRestart()).catch(reason => {
        setRestarting(false);
        notify.error(reason instanceof Error ? reason.message : String(reason));
      });
      return;
    }
    notify.info(preview ? "预览模式：实际桌面端将在此处重启工作台以生效插件变更" : "请重新启动桌面应用以应用插件变更");
  };

  const renderRow = (entry: UnifiedPluginEntry, showMarketAction: boolean): React.JSX.Element => {
    const isSelected = selected?.id === entry.id;
    const installed = entry.installed;
    const latest = entry.latestMarketVersion;
    const isDimmed = installed !== undefined && (!installed.enabled || installed.runtime === "blocked");
    const rowBusy = isEntryBusy(entry.id);
    const versionText = entry.hasUpdate && installed && latest
      ? `${installed.version} → ${latest.version}`
      : installed?.version ?? latest?.version ?? "";

    return (
      <div
        key={`${showMarketAction ? "m" : "i"}:${entry.id}`}
        role="option"
        tabIndex={0}
        aria-selected={isSelected}
        className={`plugin-hub-row${isDimmed ? " is-dimmed" : ""}`}
        onClick={() => {setSelectedId(entry.id); setTab("overview");}}
        onKeyDown={event => {
          if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            setSelectedId(entry.id);
            setTab("overview");
          }
        }}
      >
        <span className="plugin-hub-icon plugin-hub-icon-row" data-tone={toneForId(entry.id)} aria-hidden="true">
          <Package size={18} strokeWidth={1.65} />
        </span>
        <div className="plugin-hub-row-main">
          {/* Line 1: Plugin name + version */}
          <div className="plugin-hub-row-top">
            <span className="plugin-hub-row-name">{entry.name}</span>
            {versionText && <span className="plugin-hub-row-version">{versionText}</span>}
          </div>
          {/* Line 2: Description */}
          <div className="plugin-hub-row-desc">{entry.description}</div>
          {/* Line 3: Always quiet plugin id + inline action button */}
          <div className="plugin-hub-row-bottom">
            <span className="plugin-hub-row-status">
              <span className="plugin-hub-row-id">{entry.id}</span>
            </span>
            <span className="plugin-hub-row-actions" onClick={event => event.stopPropagation()}>
              {rowBusy ? (
                <span className="plugin-hub-row-busy">处理中…</span>
              ) : installed && (installed.runtime === "restart" || installed.pendingRemoval) ? (
                <ControlHint content={restarting ? "正在重启…" : "立即重启"}>
                  <button
                    type="button"
                    className={`plugin-hub-row-icon-action is-accent${restarting ? " is-spinning" : ""}`}
                    aria-label={restarting ? "正在重启…" : "立即重启"}
                    disabled={restarting}
                    onClick={handleRestartClick}
                  >
                    <RotateCcw size={13} strokeWidth={1.9} aria-hidden="true" />
                  </button>
                </ControlHint>
              ) : (showMarketAction || entry.hasUpdate || installed === undefined) && latest && (latest.relation === "update" || latest.relation === "rebuilt" || latest.relation === "available") && !latest.diagnostic ? (
                <ControlHint content={latest.relation === "available" ? "安装" : `更新至 ${latest.version}`}>
                  <button
                    type="button"
                    className="plugin-hub-row-icon-action is-accent"
                    aria-label={latest.relation === "available" ? "安装" : `更新至 ${latest.version}`}
                    disabled={rowBusy}
                    onClick={() => void handleInstallMarket(entry, latest, true)}
                  >
                    {latest.relation === "available"
                      ? <Download size={13} strokeWidth={1.9} aria-hidden="true" />
                      : <ArrowUp size={13} strokeWidth={2.1} aria-hidden="true" />}
                  </button>
                </ControlHint>
              ) : installed ? (
                <ControlHint content="管理">
                  <ActionMenu
                    label={`管理 ${entry.name}`}
                    className="plugin-hub-row-gear-menu"
                    contentClassName="plugin-hub-menu"
                    triggerClassName="plugin-hub-row-gear"
                    trigger={<Settings size={13} strokeWidth={1.75} />}
                    showTitle={false}
                    portal
                  >
                    <MenuItem className="plugin-hub-menu-item" disabled={Boolean(rowBusy || installed.pendingRemoval)}
                      onClick={() => void handleToggleEnabled(installed)}>
                      <span>{installed.enabled ? "禁用" : "启用"}</span>
                    </MenuItem>
                    {onOpenPluginSettings && (
                      <MenuItem className="plugin-hub-menu-item" onClick={() => onOpenPluginSettings(installed.id)}>
                        <span>插件设置</span>
                      </MenuItem>
                    )}
                    <MenuItem className="plugin-hub-menu-item" disabled={Boolean(rowBusy || installed.pendingRemoval)}
                      onClick={() => void handleExportPackage(installed)}>
                      <span>导出插件包（.rax）…</span>
                    </MenuItem>
                    <MenuItem className="plugin-hub-menu-item" disabled={Boolean(rowBusy || installed.pendingRemoval)}
                      onClick={() => handleRequestUninstall(installed)}>
                      <span>卸载</span>
                    </MenuItem>
                  </ActionMenu>
                </ControlHint>
              ) : null}
            </span>
          </div>
        </div>
      </div>
    );
  };

  const selectedDependencies = useMemo(
    () => selected?.installed?.dependencies ?? selectedVersion?.dependencies ?? [],
    [selected, selectedVersion],
  );

  const selectedBusy = isEntryBusy(selected?.id);

  return (
    <section className="plugin-hub" aria-label="插件中心">
      <div className="plugin-hub-body">
        {/* Left VS Code-inspired sidebar */}
        <aside className="plugin-hub-sidebar" aria-label="插件列表">
          <div className="plugin-hub-sidebar-header">
            <h1 className="plugin-hub-sidebar-title">插件中心</h1>
            <div className="plugin-hub-header-actions">
              <ControlHint content="刷新">
                <button type="button" className="plugin-hub-icon-btn" aria-label="刷新插件与市场" disabled={!gateway || anyBusy || loading}
                  onClick={() => void refreshAll(true)}>
                  <RefreshCw size={14} strokeWidth={1.8} />
                </button>
              </ControlHint>
              <ActionMenu
                label="更多操作"
                className="plugin-hub-more-menu"
                contentClassName="plugin-hub-menu"
                triggerClassName="plugin-hub-icon-btn"
                trigger={<MoreHorizontal size={15} strokeWidth={1.8} />}
                portal
              >
                <MenuItem className="plugin-hub-menu-item" disabled={!gateway?.market || totalUpdatesCount === 0 || anyBusy}
                  onClick={() => void handleUpdateAll()}>
                  <span>全部更新</span>
                  <span>{totalUpdatesCount}</span>
                </MenuItem>
                <MenuItem className="plugin-hub-menu-item" disabled={!gateway || isEntryBusy("__import__")} onClick={() => void handleImportPackage()}>
                  <span>导入本地 .rax 包…</span>
                </MenuItem>
              </ActionMenu>
            </div>
          </div>

          <div className="plugin-hub-search-wrap">
            <div className="plugin-hub-search">
              <Search size={14} strokeWidth={1.8} aria-hidden="true" />
              <input
                ref={searchRef}
                aria-label="搜索插件"
                placeholder="在已安装与市场中搜索插件…"
                value={query}
                onChange={event => setQuery(event.target.value)}
                onKeyDown={event => {
                  if (event.key === "Escape" && query) {
                    event.stopPropagation();
                    setQuery("");
                  }
                }}
              />
              {query && (
                <button type="button" className="plugin-hub-search-clear" aria-label="清空搜索" onClick={() => setQuery("")}>
                  <X size={12} />
                </button>
              )}
              <ActionMenu
                label="筛选插件"
                className="plugin-hub-filter-menu"
                contentClassName="plugin-hub-menu"
                triggerClassName="plugin-hub-search-filter"
                trigger={<Filter size={13} strokeWidth={1.8} />}
                portal
              >
                <MenuItem className="plugin-hub-menu-item" onClick={() => setQuery("@installed")}><span>已安装</span><span>@installed</span></MenuItem>
                <MenuItem className="plugin-hub-menu-item" onClick={() => setQuery("@updates")}><span>可更新</span><span>@updates</span></MenuItem>
                <MenuItem className="plugin-hub-menu-item" onClick={() => setQuery("@enabled")}><span>已启用</span><span>@enabled</span></MenuItem>
                <MenuItem className="plugin-hub-menu-item" onClick={() => setQuery("@disabled")}><span>已禁用</span><span>@disabled</span></MenuItem>
                <MenuItem className="plugin-hub-menu-item" onClick={() => setQuery("@blocked")}><span>加载受阻</span><span>@blocked</span></MenuItem>
                <MenuItem className="plugin-hub-menu-item" onClick={() => setQuery("@restart")}><span>待重启</span><span>@restart</span></MenuItem>
                <MenuItem className="plugin-hub-menu-item" onClick={() => setQuery("@market")}><span>全部市场插件</span><span>@market</span></MenuItem>
              </ActionMenu>
            </div>
          </div>

          <div className="plugin-hub-list-scroll" role="listbox" aria-label="插件条目">
            {!gateway ? (
              <p className="plugin-hub-empty">本地插件管理需要在桌面应用或交互预览中运行。</p>
            ) : loading && entries.length === 0 ? (
              <div role="status" aria-busy="true" className="space-y-1">
                <span className="sr-only">正在读取插件…</span>
                {[
                  {name: "w-28", desc: "w-44", id: "w-24"},
                  {name: "w-32", desc: "w-40", id: "w-28"},
                  {name: "w-24", desc: "w-48", id: "w-20"},
                  {name: "w-36", desc: "w-36", id: "w-28"},
                  {name: "w-28", desc: "w-44", id: "w-24"},
                  {name: "w-32", desc: "w-40", id: "w-24"},
                ].map((row, index) => (
                  <div key={index} className="plugin-hub-row cursor-default" aria-hidden="true">
                    <Skeleton aria-hidden="true" className="size-[38px] rounded-[9px] bg-foreground/[0.07] dark:bg-muted" />
                    <div className="plugin-hub-row-main">
                      <div className="plugin-hub-row-top">
                        <Skeleton aria-hidden="true" className={`h-3.5 rounded-md bg-foreground/[0.07] dark:bg-muted ${row.name}`} />
                        <Skeleton aria-hidden="true" className="h-3 w-10 rounded-md bg-foreground/[0.07] dark:bg-muted" />
                      </div>
                      <Skeleton aria-hidden="true" className={`h-3 max-w-full rounded-md bg-foreground/[0.07] dark:bg-muted ${row.desc}`} />
                      <div className="plugin-hub-row-bottom">
                        <Skeleton aria-hidden="true" className={`h-2.5 rounded-md bg-foreground/[0.07] dark:bg-muted ${row.id}`} />
                        <Skeleton aria-hidden="true" className="size-[22px] rounded-full bg-foreground/[0.07] dark:bg-muted" />
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            ) : isSearching ? (
              searchResults.length === 0 ? (
                <p className="plugin-hub-empty">没有匹配的插件</p>
              ) : (
                <div className="plugin-hub-section">
                  <div className="plugin-hub-section-header">
                    <span>搜索结果</span>
                    <span className="plugin-hub-section-count">{searchResults.length}</span>
                  </div>
                  {searchResults.map(entry => renderRow(entry, entry.installed === undefined || entry.hasUpdate))}
                </div>
              )
            ) : installedList.length === 0 ? (
              <p className="plugin-hub-empty">尚未安装插件，可在上方搜索框搜索安装</p>
            ) : (
              installedList.map(entry => renderRow(entry, entry.hasUpdate))
            )}
          </div>
        </aside>

        {/* Right open editorial detail canvas */}
        <div className="plugin-hub-detail" aria-label="插件详情">
          {!selected && loading && entries.length === 0 ? (
            <div aria-busy="true" aria-hidden="true" className="flex flex-1 flex-col">
              <header className="plugin-hub-hero">
                <Skeleton aria-hidden="true" className="size-14 shrink-0 rounded-[13px] bg-foreground/[0.07] dark:bg-muted" />
                <div className="plugin-hub-hero-main space-y-3">
                  <div className="plugin-hub-hero-title-row">
                    <Skeleton aria-hidden="true" className="h-6 w-44 rounded-md bg-foreground/[0.07] dark:bg-muted" />
                    <Skeleton aria-hidden="true" className="h-4 w-14 rounded-md bg-foreground/[0.07] dark:bg-muted" />
                    <Skeleton aria-hidden="true" className="h-4 w-36 rounded-md bg-foreground/[0.07] dark:bg-muted" />
                  </div>
                  <Skeleton aria-hidden="true" className="h-4 w-3/4 max-w-xl rounded-md bg-foreground/[0.07] dark:bg-muted" />
                  <div className="plugin-hub-actions">
                    <Skeleton aria-hidden="true" className="h-7 w-20 rounded-full bg-foreground/[0.07] dark:bg-muted" />
                    <Skeleton aria-hidden="true" className="h-7 w-16 rounded-full bg-foreground/[0.07] dark:bg-muted" />
                    <Skeleton aria-hidden="true" className="h-7 w-24 rounded-full bg-foreground/[0.07] dark:bg-muted" />
                  </div>
                </div>
              </header>
              <div className="plugin-hub-tabs">
                <div className="flex h-9 items-center"><Skeleton aria-hidden="true" className="h-3.5 w-12 rounded-md bg-foreground/[0.07] dark:bg-muted" /></div>
                <div className="flex h-9 items-center"><Skeleton aria-hidden="true" className="h-3.5 w-14 rounded-md bg-foreground/[0.07] dark:bg-muted" /></div>
                <div className="flex h-9 items-center"><Skeleton aria-hidden="true" className="h-3.5 w-16 rounded-md bg-foreground/[0.07] dark:bg-muted" /></div>
              </div>
              <div className="plugin-hub-detail-grid">
                <div className="plugin-hub-editorial space-y-6">
                  <div className="space-y-3">
                    <Skeleton aria-hidden="true" className="h-5 w-36 rounded-md bg-foreground/[0.07] dark:bg-muted" />
                    <Skeleton aria-hidden="true" className="h-3.5 w-full rounded-md bg-foreground/[0.07] dark:bg-muted" />
                    <Skeleton aria-hidden="true" className="h-3.5 w-11/12 rounded-md bg-foreground/[0.07] dark:bg-muted" />
                    <Skeleton aria-hidden="true" className="h-3.5 w-4/5 rounded-md bg-foreground/[0.07] dark:bg-muted" />
                  </div>
                  <div className="space-y-3">
                    <Skeleton aria-hidden="true" className="h-4 w-28 rounded-md bg-foreground/[0.07] dark:bg-muted" />
                    <div className="plugin-hub-capability-list">
                      {[0, 1, 2, 3].map(index => (
                        <div key={index} className="plugin-hub-capability-item">
                          <Skeleton aria-hidden="true" className="size-4 rounded-full bg-foreground/[0.07] dark:bg-muted" />
                          <Skeleton aria-hidden="true" className="h-3.5 w-32 rounded-md bg-foreground/[0.07] dark:bg-muted" />
                        </div>
                      ))}
                    </div>
                  </div>
                  <div className="space-y-2.5">
                    <Skeleton aria-hidden="true" className="h-4 w-32 rounded-md bg-foreground/[0.07] dark:bg-muted" />
                    <Skeleton aria-hidden="true" className="h-3.5 w-full rounded-md bg-foreground/[0.07] dark:bg-muted" />
                    <Skeleton aria-hidden="true" className="h-3.5 w-5/6 rounded-md bg-foreground/[0.07] dark:bg-muted" />
                  </div>
                </div>
                <aside className="space-y-4">
                  <Skeleton aria-hidden="true" className="h-4 w-20 rounded-md bg-foreground/[0.07] dark:bg-muted" />
                  {[0, 1, 2, 3, 4].map(index => (
                    <div key={index} className="flex items-center justify-between gap-3">
                      <Skeleton aria-hidden="true" className="h-3.5 w-16 rounded-md bg-foreground/[0.07] dark:bg-muted" />
                      <Skeleton aria-hidden="true" className="h-3.5 w-20 rounded-md bg-foreground/[0.07] dark:bg-muted" />
                    </div>
                  ))}
                </aside>
              </div>
            </div>
          ) : !selected ? (
            <div className="plugin-hub-empty">选择左侧插件查看详情、依赖关系与运行状态。</div>
          ) : (
            <>
              <header className="plugin-hub-hero">
                <span className="plugin-hub-icon plugin-hub-icon-lg" data-tone={toneForId(selected.id)} aria-hidden="true">
                  <Puzzle size={26} strokeWidth={1.6} />
                </span>
                <div className="plugin-hub-hero-main">
                  <div className="plugin-hub-hero-title-row">
                    <h2 className="plugin-hub-hero-title">{selected.name}</h2>
                    <span className="plugin-hub-hero-mono">
                      v{selected.installed?.version ?? selectedVersion?.version ?? "0.0.0"}
                    </span>
                    <span className="plugin-hub-hero-mono">{selected.id}</span>
                  </div>
                  <p className="plugin-hub-hero-desc">{selected.description}</p>
                  <div className="plugin-hub-actions">
                    {/* 1. Restart (only when THIS selected plugin itself needs restart) */}
                    {(selected.installed?.runtime === "restart" || selected.installed?.pendingRemoval) && (
                      <button type="button" className="plugin-hub-btn plugin-hub-btn-primary" disabled={restarting} onClick={handleRestartClick}>
                        {restarting ? "正在重启…" : "立即重启"}
                      </button>
                    )}

                    {/* 2. Update to x.x.x (left of Enable/Disable, no dropdown, hidden when no update) */}
                    {selected.installed && selected.hasUpdate && selectedVersion && (
                      <button
                        type="button"
                        className="plugin-hub-btn plugin-hub-btn-primary"
                        disabled={!gateway?.market || selectedBusy || selectedVersion.diagnostic !== undefined}
                        onClick={() => void handleInstallMarket(selected, selectedVersion, selected.installed?.enabled ?? true)}
                      >
                        更新至 {selectedVersion.version}
                      </button>
                    )}

                    {/* 3. Enable / Disable (for installed plugins) */}
                    {selected.installed && (
                      <button
                        type="button"
                        className="plugin-hub-btn"
                        disabled={!gateway || selectedBusy || selected.installed.pendingRemoval}
                        onClick={() => void handleToggleEnabled(selected.installed!)}
                      >
                        {selected.installed.enabled ? "禁用" : "启用"}
                      </button>
                    )}

                    {/* 4. Install (when not installed) or Uninstall (when installed), with dropdown for Install Specific Version */}
                    {!selected.installed && selectedVersion && (
                      <div className="plugin-hub-split">
                        <button
                          type="button"
                          className="plugin-hub-btn plugin-hub-btn-primary plugin-hub-split-main"
                          disabled={!gateway?.market || selectedBusy || selectedVersion.diagnostic !== undefined}
                          onClick={() => void handleInstallMarket(selected, selectedVersion, true)}
                        >
                          安装
                        </button>
                        <ActionMenu
                          label="更多安装选项"
                          className="plugin-hub-split-menu"
                          contentClassName="plugin-hub-menu"
                          triggerClassName="plugin-hub-split-caret"
                          trigger={<ChevronDown size={13} />}
                          disabled={!gateway?.market || selectedBusy}
                          showTitle={false}
                          portal
                        >
                          {selectedVersion.diagnostic === undefined && (
                            <MenuItem className="plugin-hub-menu-item"
                              onClick={() => void handleInstallMarket(selected, selectedVersion, false)}>
                              <span>仅安装（保持禁用）</span>
                            </MenuItem>
                          )}
                          {selected.market && selected.market.versions.length > 0 && (
                            <MenuItem className="plugin-hub-menu-item"
                              onClick={() => setVersionPickerEntry(selected)}>
                              <span>安装特定版本…</span>
                            </MenuItem>
                          )}
                        </ActionMenu>
                      </div>
                    )}

                    {selected.installed && (
                      selected.market && selected.market.versions.length > 0 ? (
                        <div className="plugin-hub-split">
                          <button
                            type="button"
                            className="plugin-hub-btn plugin-hub-btn-danger plugin-hub-split-main"
                            disabled={Boolean(!gateway || selectedBusy || selected.installed.pendingRemoval)}
                            onClick={() => handleRequestUninstall(selected.installed!)}
                          >
                            卸载
                          </button>
                          <ActionMenu
                            label="更多版本与卸载选项"
                            className="plugin-hub-split-menu"
                            contentClassName="plugin-hub-menu"
                            triggerClassName="plugin-hub-split-caret plugin-hub-split-caret-danger"
                            trigger={<ChevronDown size={13} />}
                            disabled={Boolean(!gateway || selectedBusy || selected.installed.pendingRemoval)}
                            showTitle={false}
                            portal
                          >
                            <MenuItem className="plugin-hub-menu-item"
                              onClick={() => setVersionPickerEntry(selected)}>
                              <span>安装特定版本…</span>
                            </MenuItem>
                          </ActionMenu>
                        </div>
                      ) : (
                        <button
                          type="button"
                          className="plugin-hub-btn plugin-hub-btn-danger"
                          disabled={Boolean(!gateway || selectedBusy || selected.installed.pendingRemoval)}
                          onClick={() => handleRequestUninstall(selected.installed!)}
                        >
                          卸载
                        </button>
                      )
                    )}

                    {/* 5. Plugin management gear menu (Plugin Settings + Export .rax package) */}
                    {selected.installed && (
                      <ActionMenu
                        label={`管理 ${selected.name}`}
                        className="plugin-hub-detail-gear-menu"
                        contentClassName="plugin-hub-menu"
                        triggerClassName="plugin-hub-icon-btn"
                        trigger={<Settings size={15} strokeWidth={1.75} />}
                        disabled={Boolean(selectedBusy)}
                        portal
                      >
                        {onOpenPluginSettings && (
                          <MenuItem className="plugin-hub-menu-item" onClick={() => onOpenPluginSettings(selected.installed!.id)}>
                            <span>插件设置</span>
                          </MenuItem>
                        )}
                        <MenuItem className="plugin-hub-menu-item" disabled={Boolean(selectedBusy || selected.installed.pendingRemoval)}
                          onClick={() => void handleExportPackage(selected.installed!)}>
                          <span>导出插件包（.rax）…</span>
                        </MenuItem>
                      </ActionMenu>
                    )}
                  </div>
                </div>
              </header>

              <nav className="plugin-hub-tabs" role="tablist" aria-label="插件详情视图">
                {([
                  ["overview", "概览"],
                  ["changelog", "更新日志"],
                  ...(selectedDependencies.length > 0 ? [["dependencies", `依赖 (${selectedDependencies.length})`] as const] : []),
                ] as const).map(([key, label]) => (
                  <button
                    key={key}
                    type="button"
                    role="tab"
                    className="plugin-hub-tab"
                    aria-selected={tab === key}
                    onClick={() => setTab(key)}
                  >
                    {label}
                  </button>
                ))}
              </nav>

              <div className="plugin-hub-detail-grid">
                <div className="plugin-hub-editorial">
                  {/* Single-plugin fault isolation diagnostic block */}
                  {(selected.installed?.diagnostic || selectedVersion?.diagnostic) && (
                    <div className="plugin-hub-diagnostic" role="alert">
                      <h3 className="plugin-hub-diagnostic-title">
                        <AlertCircle size={15} strokeWidth={2} />
                        <span>
                          {selected.installed?.runtime === "blocked"
                            ? `加载受阻 · 其余 ${plugins.filter(p => p.runtime === "active").length} 个健康插件正常运行`
                            : "兼容性诊断提示"}
                        </span>
                      </h3>
                      <p className="plugin-hub-diagnostic-text">{selected.installed?.diagnostic ?? selectedVersion?.diagnostic}</p>
                      <div className="plugin-hub-diagnostic-actions">
                        <button type="button" className="plugin-hub-btn" onClick={() => {
                          const text = selected.installed?.diagnostic ?? selectedVersion?.diagnostic ?? "";
                          void navigator.clipboard?.writeText(text).then(
                            () => notify.success("已复制完整诊断信息"),
                            () => notify.info(text),
                          );
                        }}>
                          <Copy size={13} />
                          <span>复制诊断信息</span>
                        </button>
                      </div>
                    </div>
                  )}

                  {tab === "overview" && (
                    <article className="plugin-hub-readme">
                      {selected.installed?.readmeMarkdown ? (
                        <ReactMarkdown>{selected.installed.readmeMarkdown}</ReactMarkdown>
                      ) : (
                        <>
                          <h2>{selected.name}</h2>
                          <p>{selected.description}</p>
                        </>
                      )}
                    </article>
                  )}

                  {tab === "changelog" && (
                    <article className="plugin-hub-readme">
                      {selected.installed?.changelogMarkdown ? (
                        <ReactMarkdown>{selected.installed.changelogMarkdown}</ReactMarkdown>
                      ) : (
                        <p className="plugin-hub-hero-desc">暂无更新日志。</p>
                      )}
                    </article>
                  )}

                  {tab === "dependencies" && (
                    <div className="plugin-hub-vsc-deps" role="list" aria-label="插件依赖">
                      {selectedDependencies.map(dep => {
                        const depId = parseDependencyId(dep);
                        const target = entries.find(e => e.id === depId);
                        const displayName = target?.name ?? depId;
                        const detailText = target?.description ?? dep;
                        return (
                          <button
                            key={dep}
                            type="button"
                            className="plugin-hub-vsc-dep-item"
                            disabled={!target}
                            onClick={() => {
                              if (target) {
                                setSelectedId(target.id);
                                setTab("overview");
                              }
                            }}
                          >
                            <span className="plugin-hub-icon plugin-hub-icon-row" data-tone={toneForId(depId)} aria-hidden="true">
                              <Package size={18} strokeWidth={1.65} />
                            </span>
                            <span className="plugin-hub-vsc-dep-body">
                              <span className="plugin-hub-vsc-dep-head">
                                <strong>{displayName}</strong>
                                <code className="plugin-hub-vsc-dep-id">{depId}</code>
                              </span>
                              <span className="plugin-hub-vsc-dep-sub">{detailText}</span>
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  )}

                </div>

                {/* Right borderless metadata rail (matching VS Code Installation + optional Resources sidebar) */}
                <aside className="plugin-hub-meta-rail" aria-label="安装信息">
                  <div className="plugin-hub-meta-group">
                    <p className="plugin-hub-meta-label">安装信息</p>
                    <dl className="plugin-hub-meta-dl">
                      <div>
                        <dt>标识符</dt>
                        <dd className="plugin-hub-hero-mono">{selected.id}</dd>
                      </div>
                      <div>
                        <dt>版本</dt>
                        <dd>{selected.installed?.version ?? selectedVersion?.version ?? "—"}</dd>
                      </div>
                      {selected.installed?.updatedAt && (
                        <div>
                          <dt>更新日期</dt>
                          <dd>{selected.installed.updatedAt}</dd>
                        </div>
                      )}
                      {(selected.installed?.sizeBytes ?? selectedVersion?.bytes) !== undefined && (
                        <div>
                          <dt>大小</dt>
                          <dd>{formatBytes((selected.installed?.sizeBytes ?? selectedVersion?.bytes)!)}</dd>
                        </div>
                      )}
                      <div>
                        <dt>来源</dt>
                        <dd>{selected.installed?.origin === "bundled" ? "随应用提供" : selected.market ? "插件市场" : "本地安装"}</dd>
                      </div>
                    </dl>
                  </div>
                  {selected.installed?.resources && selected.installed.resources.length > 0 && (
                    <div className="plugin-hub-meta-group">
                      <p className="plugin-hub-meta-label">相关资源</p>
                      <ul className="plugin-hub-resource-list">
                        {selected.installed.resources.map(item => (
                          <li key={`${item.label}:${item.url}`}>
                            <a className="plugin-hub-resource-link" href={item.url} target="_blank" rel="noreferrer">
                              {renderResourceIcon(item.kind)}
                              <span>{item.label}</span>
                            </a>
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}
                </aside>
              </div>
            </>
          )}
        </div>
      </div>

      {/* Install specific version picker (reusing shared @research-assistant/common-components/picker) */}
      {versionPickerEntry && (
        <Dialog open onClose={() => {if (!isEntryBusy(versionPickerEntry.id)) setVersionPickerEntry(undefined);}}
          backdrop={<div className="plugin-hub-picker-backdrop" />}
          aria-label={`安装特定版本 · ${versionPickerEntry.name}`} className="plugin-hub-version-picker-dialog">
          <SearchablePickerPanel
            options={(versionPickerEntry.market?.versions ?? []).map(ver => ({
              id: ver.version,
              title: `v${ver.version}`,
              subtitle: `${ver.relation === "installed" ? "当前已安装" : ver.relation === "update" ? "可更新" : ver.relation === "rebuilt" ? "新构建" : "可用版本"} · ${formatBytes(ver.bytes)}${ver.diagnostic ? ` · ${ver.diagnostic}` : ""}`,
              disabled: ver.diagnostic !== undefined,
            }))}
            selectedId={versionPickerEntry.installed?.version}
            searchPlaceholder={`搜索 ${versionPickerEntry.name} 的可用版本…`}
            listLabel="可用版本"
            emptyText="没有匹配的版本"
            itemIcon={<Package size={14} />}
            disabled={isEntryBusy(versionPickerEntry.id)}
            onDismiss={() => setVersionPickerEntry(undefined)}
            onSelect={versionId => {
              const targetEntry = versionPickerEntry;
              const targetVersion = targetEntry.market?.versions.find(v => v.version === versionId);
              setVersionPickerEntry(undefined);
              if (targetVersion) void handleInstallMarket(targetEntry, targetVersion, targetEntry.installed?.enabled ?? true);
            }}
          />
        </Dialog>
      )}

      {/* Uninstall confirmation OverlayDialog (cascades to dependent plugins) */}
      {removing && (
        <Dialog open onClose={() => {if (!isEntryBusy(removing.target.id)) setRemoving(undefined);}}
          backdrop={<div className="plugin-hub-backdrop" />}
          className="plugin-hub-dialog" aria-describedby="plugin-hub-uninstall-desc">
          <DialogHeading>
            {removing.dependents.length > 0
              ? `卸载「${removing.target.name}」将一并卸载 ${removing.dependents.length} 个依赖它的插件`
              : `卸载「${removing.target.name}」？`}
          </DialogHeading>
          <p id="plugin-hub-uninstall-desc">
            {removing.dependents.length > 0
              ? `以下已安装插件强依赖「${removing.target.name}」，卸载时将一并移除。原有本地数据按原存储规则保留，更改在重启工作台后生效：`
              : "将移除插件程序包。原有本地数据按原存储规则保留，更改在重启工作台后生效。"}
          </p>
          {removing.dependents.length > 0 && (
            <div className="plugin-hub-dialog-list">
              {removing.dependents.map(dep => (
                <div key={dep.id} className="plugin-hub-dialog-row">
                  <strong>{dep.name}</strong>
                  <span>{dep.id} · 强依赖此插件</span>
                </div>
              ))}
            </div>
          )}
          <footer>
            <button type="button" className="plugin-hub-btn" disabled={isEntryBusy(removing.target.id)} onClick={() => setRemoving(undefined)}>取消</button>
            <button type="button" className="plugin-hub-btn plugin-hub-btn-danger" disabled={isEntryBusy(removing.target.id)} onClick={() => void handleConfirmUninstall()}>
              {removing.dependents.length > 0 ? `一并卸载这 ${removing.dependents.length + 1} 个插件` : "确认卸载"}
            </button>
          </footer>
        </Dialog>
      )}

      {/* Dependency-impact disable confirmation OverlayDialog (only Cancel or Cascade Disable) */}
      {disableImpact && (
        <Dialog open onClose={() => {if (!isEntryBusy(disableImpact.target.id)) setDisableImpact(undefined);}}
          backdrop={<div className="plugin-hub-backdrop" />}
          className="plugin-hub-dialog" aria-describedby="plugin-hub-impact-desc">
          <DialogHeading>禁用「{disableImpact.target.name}」将影响 {disableImpact.dependents.length} 个已启用插件</DialogHeading>
          <p id="plugin-hub-impact-desc">以下健康插件强依赖「{disableImpact.target.name}」。为避免工作台出现加载受阻，禁用时需一并停用它们，更改将在下次重启后生效：</p>
          <div className="plugin-hub-dialog-list">
            {disableImpact.dependents.map(dep => (
              <div key={dep.id} className="plugin-hub-dialog-row">
                <strong>{dep.name}</strong>
                <span>{dep.id} · 强依赖此插件</span>
              </div>
            ))}
          </div>
          <footer>
            <button type="button" className="plugin-hub-btn" disabled={isEntryBusy(disableImpact.target.id)} onClick={() => setDisableImpact(undefined)}>取消</button>
            <button type="button" className="plugin-hub-btn plugin-hub-btn-danger" disabled={isEntryBusy(disableImpact.target.id)}
              onClick={() => void handleConfirmCascadeDisable()}>
              一并禁用这 {disableImpact.dependents.length + 1} 个插件
            </button>
          </footer>
        </Dialog>
      )}
    </section>
  );
});
