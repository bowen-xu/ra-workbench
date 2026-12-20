import {useEffect, useRef, useState} from "react";
import {Download, Search, RefreshCw} from "lucide-react";
import {DialogHeading} from "@ariakit/react";
import {Dialog} from "../../components/overlay/OverlayDialog";
import {PluginListDetail} from "./PluginListDetail";
import {PluginListDetailSkeleton} from "./SettingsSkeletons";
import {PluginMarketSettings, type PluginMarketViewGateway} from "./PluginMarketSettings";
import "./PluginManagementSettings.css";

export type PluginResourceLinkKind = "repository" | "issues" | "license" | "website" | "documentation" | "link";

export interface PluginResourceLinkView {
  readonly label: string;
  readonly url: string;
  readonly kind?: PluginResourceLinkKind;
}

export interface PluginSettingItemView {
  readonly key: string;
  readonly title: string;
  readonly description?: string;
  readonly kind: "boolean" | "string";
  readonly value: boolean | string;
}

export interface ManagedPluginView {
  readonly id: string;
  readonly name: string;
  readonly version: string;
  readonly description: string;
  readonly enabled: boolean;
  readonly runtime: "active" | "standby" | "disabled" | "blocked" | "restart" | "loading";
  readonly pendingRemoval?: boolean;
  readonly origin?: "installed" | "bundled";
  readonly updatedAt?: string;
  readonly sizeBytes?: number;
  readonly resources?: readonly PluginResourceLinkView[];
  readonly readmeMarkdown?: string;
  readonly changelogMarkdown?: string;
  readonly settings?: readonly PluginSettingItemView[];
  /** Required plugins it lacks, directly or through the plugins it requires:
   * never installed, or scheduled for removal. */
  readonly missingDependencies?: readonly string[];
  /** Required plugins that are installed but not selected for the next start. */
  readonly disabledDependencies?: readonly string[];
  readonly dependencies: readonly string[];
  readonly capabilities: readonly string[];
  readonly diagnostic?: string;
}

/** A change that brought other plugins along: required dependencies it
 * installed from the plugin market, and already installed ones an enabling
 * turned on with the plugin. */
export interface PluginChangeView {
  readonly plugin: ManagedPluginView;
  readonly installed: readonly ManagedPluginView[];
  readonly enabled: readonly ManagedPluginView[];
}
/** UI port. Installation and runtime authority remain with the eventual Core backend. */
export interface PluginManagementViewGateway {
  list(): Promise<readonly ManagedPluginView[]>;
  importPackage(): Promise<PluginChangeView | null>;
  exportPackage?(id: string): Promise<string | null>;
  /** Enabling installs what the target requires and this machine lacks from
   * the plugin market, then turns on the target and its installed dependencies. */
  setEnabled(id: string, enabled: boolean): Promise<PluginChangeView>;
  /** The same for a plugin that is already enabled. */
  installDependencies(id: string): Promise<PluginChangeView>;
  uninstall(id: string): Promise<void>;
  subscribe?(listener: () => void): () => void;
  readonly market?: PluginMarketViewGateway;
}

const statuses = {active: "运行中", standby: "按需就绪", disabled: "已禁用", blocked: "加载受阻", restart: "待重启生效", loading: "正在加载"};
const names = (plugin: ManagedPluginView): string => plugin.name;
/** The dependencies an enabling brought along, each with how it came. */
function brought(installed: readonly ManagedPluginView[], enabled: readonly ManagedPluginView[], adverb: string): string {
  return [
    ...(installed.length > 0 ? [`${adverb}从插件市场安装并启用了依赖：${installed.map(item => `${item.name} ${item.version}`).join("、")}`] : []),
    ...(enabled.length > 0 ? [`${adverb}启用了依赖：${enabled.map(names).join("、")}`] : []),
  ].join("；");
}

export function PluginManagementSettings({gateway, active = true, preview = false}: {
  readonly gateway?: PluginManagementViewGateway;
  readonly active?: boolean;
  readonly preview?: boolean;
}): React.JSX.Element {
  const [plugins, setPlugins] = useState<readonly ManagedPluginView[]>([]);
  const [selectedId, select] = useState<string>();
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState("all");
  const [pending, setPending] = useState<{readonly kind: "toggle" | "dependencies" | "uninstall" | "import" | "refresh"; readonly id?: string; readonly label: string}>();
  const [loading, setLoading] = useState(Boolean(gateway));
  const [error, setError] = useState<string>();
  const [notice, setNotice] = useState<string>();
  const [page, setPage] = useState<"installed" | "market">("installed");
  const [removing, setRemoving] = useState<ManagedPluginView>();
  const readGeneration = useRef(0);
  const busy = pending !== undefined;

  useEffect(() => {
    if (!active || !gateway) return;
    let disposed = false;
    const refresh = (): void => {
      const generation = ++readGeneration.current;
      setLoading(true);
      void gateway.list()
      .then(value => {
        if (disposed || generation !== readGeneration.current) return;
        setPlugins(value);
        setError(undefined);
      })
      .catch(reason => {
        if (!disposed && generation === readGeneration.current) setError(reason instanceof Error ? reason.message : String(reason));
      })
      .finally(() => {
        if (!disposed && generation === readGeneration.current) setLoading(false);
      });
    };
    refresh();
    const unsubscribe = gateway.subscribe?.(refresh);
    return () => {disposed = true; readGeneration.current += 1; unsubscribe?.();};
  }, [gateway, active]);

  const visible = plugins.filter(plugin =>
    `${plugin.name} ${plugin.id}`.toLowerCase().includes(query.trim().toLowerCase())
    && (filter === "all" || (filter === "enabled" ? plugin.enabled : !plugin.enabled)));
  const selected = visible.find(plugin => plugin.id === selectedId) ?? visible[0];

  async function run(
    task: {readonly kind: "toggle" | "dependencies" | "uninstall" | "import" | "refresh"; readonly id?: string; readonly label: string},
    operation: (service: PluginManagementViewGateway) => Promise<void>,
  ): Promise<void> {
    if (!gateway || busy) return;
    setPending(task);
    setError(undefined);
    setNotice(undefined);
    try {
      await operation(gateway);
      const generation = ++readGeneration.current;
      const plugins = await gateway.list();
      if (generation === readGeneration.current) setPlugins(plugins);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setPending(undefined);
      setLoading(false);
    }
  }

  function importPackage(): void {
    void run({kind: "import", label: "正在导入…"}, async service => {
      const change = await service.importPackage();
      if (!change) return;
      const {plugin, installed} = change;
      select(plugin.id);
      setQuery("");
      setFilter("all");
      setNotice(`${plugin.name} 已安装。${installed.length ? `同时安装了依赖：${installed.map(names).join("、")}。` : ""}${plugin.enabled ? "" : "启用后将在下次启动时加载。"}`);
    });
  }

  return <>
    <header className="settings-page-heading plugin-settings-heading">
      <div><h2>插件</h2><p>管理本地插件、启用状态与依赖。</p></div>
      <button type="button" className="primary-button" disabled={!gateway || busy || loading} onClick={importPackage}>
        <Download size={16} aria-hidden="true"/>导入本地插件
      </button>
    </header>
    <div className="plugin-settings-pages" role="group" aria-label="插件页面">
      <button type="button" aria-pressed={page === "installed"} onClick={() => setPage("installed")}>已安装</button>
      <button type="button" aria-pressed={page === "market"} onClick={() => setPage("market")}>插件市场</button>
    </div>
    {preview && <p className="plugin-settings-message" role="note">交互预览 · 使用合成插件数据</p>}
    {!gateway && <p className="plugin-settings-message" role="status">本地插件管理需要桌面应用。</p>}
    {page === "market" ? <PluginMarketSettings active={active} {...(gateway?.market ? {gateway: gateway.market} : {})} onInstalled={plugin => {
      select(plugin.id);
      readGeneration.current += 1;
      void gateway?.list().then(setPlugins, reason => setError(reason instanceof Error ? reason.message : String(reason)));
    }}/> : <>
    {error && <p className="plugin-settings-error" role="alert">{error}</p>}
    {notice && <p className="plugin-settings-message" role="status">{notice}</p>}
    <div className="plugin-settings-toolbar">
      <label className="plugin-settings-search">
        <Search size={16} aria-hidden="true"/>
        <input aria-label="搜索已安装插件" placeholder="搜索已安装插件" value={query}
          onChange={event => setQuery(event.target.value)}/>
      </label>
      <label>显示
        <select aria-label="筛选插件状态" value={filter} onChange={event => setFilter(event.target.value)}>
          <option value="all">全部插件</option>
          <option value="enabled">已启用</option>
          <option value="disabled">已禁用</option>
        </select>
      </label>
      <button type="button" aria-label="刷新插件列表" disabled={!gateway || busy || loading}
        onClick={() => void run({kind: "refresh", label: "正在刷新…"}, async () => {setNotice("插件列表已刷新。");})}>
        <RefreshCw size={15} aria-hidden="true"/>
      </button>
    </div>
    {loading ? <PluginListDetailSkeleton statusText="正在读取插件…" /> :
      <PluginListDetail label="已安装插件" busy={busy} selected={selected} onSelect={select}
        items={visible.map(plugin => ({id: plugin.id, name: plugin.name,
          note: pending?.id === plugin.id ? pending.label : `${plugin.version} · ${statuses[plugin.runtime]}`}))}
        empty={!gateway ? "接入安装服务后显示已安装插件" : plugins.length ? "没有匹配的插件" : "尚未安装插件"}>
        {selected && <>
          <div className="plugin-settings-actions">
            {/* An enabled plugin whose required dependency is missing or disabled cannot start; this brings or turns on what it needs. */}
            {selected.enabled && (selected.missingDependencies?.length || selected.disabledDependencies?.length) ? <button type="button" disabled={!gateway || busy || loading || selected.pendingRemoval} onClick={() => void run(
              {kind: "dependencies", id: selected.id, label: selected.missingDependencies?.length ? "正在安装依赖…" : "正在启用依赖…"},
              async service => {
                const {installed, enabled} = await service.installDependencies(selected.id);
                const along = brought(installed, enabled, "");
                setNotice(along ? `已为 ${selected.name} ${along}。重启工作台后生效。` : `${selected.name} 的依赖已就绪。`);
              },
            )}>{selected.missingDependencies?.length ? "安装依赖" : "启用依赖"}</button> : null}
            <button type="button" disabled={!gateway || busy || loading || selected.pendingRemoval} onClick={() => void run(
              {kind: "toggle", id: selected.id, label: selected.enabled ? "正在禁用…" : "正在启用…"},
              async service => {
                const {installed, enabled} = await service.setEnabled(selected.id, !selected.enabled);
                const along = brought(installed, enabled, "同时");
                setNotice(`${selected.name} 的启用设置已保存。${along ? `${along}。` : ""}`);
              },
            )}>{selected.enabled ? "禁用" : "启用"}</button>
            <button type="button" disabled={!gateway || busy || loading || selected.pendingRemoval} onClick={() => {
              setError(undefined);
              setRemoving(selected);
            }}>卸载</button>
            {pending?.id === selected.id && <span role="status">{pending.label}</span>}
          </div>
          <dl>
            <div><dt>版本</dt><dd>{selected.version}</dd></div>
            {selected.origin && <div><dt>安装来源</dt><dd>{selected.origin === "bundled" ? "随应用或开发配置提供" : "本地安装"}</dd></div>}
            <div><dt>启动设置</dt><dd>{selected.enabled ? "已启用" : "已禁用"}</dd></div>
            <div><dt>运行状态</dt><dd>{statuses[selected.runtime]}</dd></div>
            <div><dt>依赖插件</dt><dd>{selected.dependencies.join("、") || "无"}</dd></div>
            <div><dt>提供能力</dt><dd>{selected.capabilities.join("、") || "无"}</dd></div>
          </dl>
          {selected.runtime === "restart" && <p className="plugin-settings-message">{selected.pendingRemoval ? "已安排卸载，重启工作台后完成。" : "重启工作台后应用此更改。"}</p>}
          {selected.diagnostic && <p role="alert" className="plugin-settings-error">{selected.diagnostic}</p>}
        </>}
      </PluginListDetail>}
    </>}
    {removing && <Dialog open onClose={() => {if (!busy) setRemoving(undefined);}}
      backdrop={<div className="plugin-settings-backdrop"/>}
      className="plugin-settings-dialog" aria-describedby="plugin-uninstall-description">
      <DialogHeading>卸载 {removing.name}？</DialogHeading>
      <p id="plugin-uninstall-description">移除插件程序包。笔记、文献与稿件资料按原存储规则管理。更改将在重启后生效。</p>
      {error && <p role="alert">{error}</p>}
      <footer>
        <button type="button" disabled={busy} onClick={() => setRemoving(undefined)}>取消</button>
        <button type="button" disabled={busy} onClick={() => void run(
          {kind: "uninstall", id: removing.id, label: "正在卸载…"},
          async service => {
            await service.uninstall(removing.id);
            setRemoving(undefined);
            setNotice(`${removing.name} 已安排卸载，重启后生效。`);
          },
        )}>{pending?.kind === "uninstall" ? "正在卸载…" : "确认卸载"}</button>
      </footer>
    </Dialog>}
  </>;
}
