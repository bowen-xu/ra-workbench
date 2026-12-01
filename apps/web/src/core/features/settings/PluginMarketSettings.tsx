import {useCallback, useEffect, useRef, useState} from "react";
import {RefreshCw, Search} from "lucide-react";
import {PluginListDetail} from "./PluginListDetail";
import type {ManagedPluginView} from "./PluginManagementSettings";

/** How a market version relates to the installed content. `rebuilt` is other
 * content under the installed version. */
export type PluginMarketRelation = "available" | "installed" | "update" | "rebuilt" | "older";
export interface PluginMarketVersionView {
  readonly version: string;
  readonly sha256: string;
  readonly bytes: number;
  readonly relation: PluginMarketRelation;
  readonly dependencies: readonly string[];
  readonly capabilities: readonly string[];
  /** Why this workbench cannot run the version. */
  readonly diagnostic?: string;
}
export interface PluginMarketItemView {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly installedVersion?: string;
  /** Newest first. */
  readonly versions: readonly PluginMarketVersionView[];
}
export interface PluginMarketView {
  readonly plugins: readonly PluginMarketItemView[];
  readonly issues: readonly {readonly file: string; readonly code: string; readonly message: string}[];
}
export interface PluginMarketViewGateway {
  list(): Promise<PluginMarketView>;
  install(id: string, version: string): Promise<ManagedPluginView>;
}

const actions: Readonly<Record<PluginMarketRelation, string>> = {available: "安装", installed: "已安装", update: "更新", rebuilt: "重新安装", older: "安装此版本"};
const size = (bytes: number): string => bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`;
function note(plugin: PluginMarketItemView): string {
  const latest = plugin.versions[0]!;
  if (plugin.installedVersion === undefined) return `${latest.version} · 未安装`;
  if (latest.relation === "update") return `已安装 ${plugin.installedVersion} · 可更新到 ${latest.version}`;
  return `已安装 ${plugin.installedVersion}${latest.relation === "rebuilt" ? " · 有新构建" : ""}`;
}

export function PluginMarketSettings({gateway, active, onInstalled}: {
  readonly gateway?: PluginMarketViewGateway;
  readonly active: boolean;
  readonly onInstalled: (plugin: ManagedPluginView) => void;
}): React.JSX.Element {
  const [market, setMarket] = useState<PluginMarketView>();
  const [selectedId, select] = useState<string>();
  const [chosen, choose] = useState<Readonly<Record<string, string>>>({});
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(Boolean(gateway));
  const [error, setError] = useState<string>();
  const [notice, setNotice] = useState<string>();
  const generation = useRef(0);

  const load = useCallback(async (service: PluginMarketViewGateway): Promise<void> => {
    const current = ++generation.current;
    setLoading(true);
    try {
      const value = await service.list();
      if (current !== generation.current) return;
      setMarket(value);
      setError(undefined);
    } catch (reason) {
      if (current === generation.current) setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      if (current === generation.current) setLoading(false);
    }
  }, []);
  useEffect(() => {
    if (!active || !gateway) return;
    void load(gateway);
    return () => {generation.current += 1;};
  }, [active, gateway, load]);

  async function install(plugin: PluginMarketItemView, version: PluginMarketVersionView): Promise<void> {
    if (!gateway || busy) return;
    setBusy(true);
    setError(undefined);
    setNotice(undefined);
    let failed: string | undefined;
    try {
      const installed = await gateway.install(plugin.id, version.version);
      setNotice(`${plugin.name} ${version.version} 已安装。${installed.enabled ? "重启工作台后生效。" : "在“已安装”中启用后，重启工作台生效。"}`);
      onInstalled(installed);
    } catch (reason) {failed = reason instanceof Error ? reason.message : String(reason);}
    await load(gateway);
    if (failed !== undefined) setError(failed);
    setBusy(false);
  }

  if (!gateway) return <p className="settings-empty">插件市场需要桌面应用。</p>;
  const visible = (market?.plugins ?? []).filter(plugin => `${plugin.name} ${plugin.id}`.toLowerCase().includes(query.trim().toLowerCase()));
  const selected = visible.find(plugin => plugin.id === selectedId) ?? visible[0];
  const version = selected && (selected.versions.find(item => item.version === chosen[selected.id]) ?? selected.versions[0]!);
  return <>
    {error && <p className="plugin-settings-error" role="alert">{error}</p>}
    {notice && <p className="plugin-settings-message" role="status">{notice}</p>}
    <div className="plugin-settings-toolbar">
      <label className="plugin-settings-search">
        <Search size={16} aria-hidden="true"/>
        <input aria-label="搜索插件市场" placeholder="搜索插件市场" value={query} onChange={event => setQuery(event.target.value)}/>
      </label>
      <button type="button" aria-label="刷新插件市场" disabled={busy || loading} onClick={() => {setNotice(undefined); void load(gateway);}}>
        <RefreshCw size={15} aria-hidden="true"/>
      </button>
    </div>
    {market?.issues.map(issue => <p key={issue.file} className="plugin-settings-error" role="note">{issue.file}：{issue.message}（{issue.code}）</p>)}
    {loading && !market ? <p role="status" className="settings-empty">正在读取插件市场…</p> : market &&
      <PluginListDetail label="插件市场" busy={busy || loading} selected={selected} onSelect={select}
        items={visible.map(plugin => ({id: plugin.id, name: plugin.name, note: note(plugin)}))}
        empty={market.plugins.length ? "没有匹配的插件" : "插件市场中还没有插件"}>
        {selected && version && <>
          <div className="plugin-settings-actions">
            <select aria-label="选择版本" value={version.version} disabled={busy}
              onChange={event => choose(current => ({...current, [selected.id]: event.target.value}))}>
              {selected.versions.map(item => <option key={item.version} value={item.version}>{item.version}{item.relation === "installed" ? "（已安装）" : ""}</option>)}
            </select>
            <button type="button" className="primary-button" disabled={busy || loading || version.relation === "installed" || version.diagnostic !== undefined}
              onClick={() => void install(selected, version)}>{actions[version.relation]}</button>
            {busy && <span role="status">正在安装…</span>}
          </div>
          <dl>
            <div><dt>已安装</dt><dd>{selected.installedVersion ?? "未安装"}</dd></div>
            <div><dt>大小</dt><dd>{size(version.bytes)}</dd></div>
            <div><dt>内容校验</dt><dd>SHA-256 {version.sha256.slice(0, 16)}</dd></div>
            <div><dt>依赖插件</dt><dd>{version.dependencies.join("、") || "无"}</dd></div>
            <div><dt>提供能力</dt><dd>{version.capabilities.join("、") || "无"}</dd></div>
          </dl>
          {version.diagnostic && <p role="alert" className="plugin-settings-error">{version.diagnostic}</p>}
        </>}
      </PluginListDetail>}
  </>;
}
