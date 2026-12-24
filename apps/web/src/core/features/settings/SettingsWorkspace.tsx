import { lazy, memo, Suspense, useEffect, useState } from "react";
import { Blocks, Box, Database, Keyboard, Monitor, Moon, Search, Settings2, SlidersHorizontal, Sun, Unplug, X } from "lucide-react";
import { ToggleGroup, ToggleGroupItem, UiTooltip } from "../../ui";
import { AppUpdateControl } from "../../components/AppUpdateControl";
import { Switch } from "../../components/Switch";
import { isDesktopRuntime } from "../../runtime/platformCore";
import { isThemeMode, useThemeMode } from "../../runtime/themeController";
import { AgentResourceSettings } from "./AgentResourceSettings";
import { DeveloperModeSettings } from "./DeveloperMode";
import { KeyboardShortcutSettings } from "./KeyboardShortcutSettings";
import { PreviewDataSettings } from "./PreviewDataSettings";
import { SettingGroup, SettingRow } from "./SettingsLayout";
import { LocalStorageSettingsSkeleton, PluginSettingsDirectorySkeleton, ServicesSettingsSkeleton } from "./SettingsSkeletons";
import "./SettingsWorkspace.css";
import { getAppRuntime } from "../../runtime/appRuntime";
import { storageBackend } from "../../runtime/storagePersistence";
import {useWorkspaceState, workspaceString} from "../../runtime/workspaceState";

import {PluginManagementSettings, type ManagedPluginView, type PluginManagementViewGateway} from "./PluginManagementSettings";

const DoclingSettings = lazy(async () => ({ default: (await import("./DoclingSettings")).DoclingSettings }));
const BrowserConnectorSettings = lazy(async () => ({ default: (await import("./BrowserConnectorSettings")).BrowserConnectorSettings }));
const LocalStorageSettings = lazy(async () => ({ default: (await import("./LocalStorageSettings")).LocalStorageSettings }));
const pages = [
  { id: "general", label: "常规", description: "外观 主题 浅色 深色 暗黑 跟随系统 theme dark light AI API 模型 运行环境 版本 检查更新", icon: Settings2 },
  { id: "shortcuts", label: "快捷键", description: "聊天 对话列表 键盘", icon: Keyboard },
  { id: "plugins", label: "插件", description: "本地插件 安装 导入 启用 禁用 卸载 依赖", icon: Box },
  { id: "resources", label: "Agent 资源", description: "技能 MCP 服务器 脚本 授权 凭据", icon: Blocks },
  { id: "services", label: "本地服务", description: "Docling PDF 解析 Chrome 文献采集 插件", icon: Unplug },
  { id: "storage", label: "存储", description: "本地数据 空间 清理 历史", icon: Database },
  { id: "advanced", label: "高级", description: "开发者模式 预览数据 模拟", icon: SlidersHorizontal },
] as const;
type SettingsPage = typeof pages[number]["id"];

const PLUGIN_SETTINGS_STORAGE_PREFIX = "research-assistant:plugin-settings.v1:";

function readPersistedPluginSettings(pluginId: string): Record<string, boolean | string> {
  try {
    const raw = getAppRuntime().storage.getItem(`${PLUGIN_SETTINGS_STORAGE_PREFIX}${pluginId}`);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const result: Record<string, boolean | string> = {};
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof value === "boolean" || typeof value === "string") result[key] = value;
    }
    return result;
  } catch {
    return {};
  }
}

function writePersistedPluginSettings(pluginId: string, values: Readonly<Record<string, boolean | string>>): void {
  try {
    getAppRuntime().storage.setItem(`${PLUGIN_SETTINGS_STORAGE_PREFIX}${pluginId}`, JSON.stringify(values));
  } catch {
    // Storage quota or unavailable storage should never crash the settings UI.
  }
}

function PluginSettingsDirectory({
  gateway,
  active,
  initialQuery,
  onOpenPluginHub,
}: {
  readonly gateway?: PluginManagementViewGateway;
  readonly active: boolean;
  readonly initialQuery?: {readonly value: string; readonly token: number};
  readonly onOpenPluginHub: () => void;
}): React.JSX.Element {
  const [plugins, setPlugins] = useState<readonly ManagedPluginView[]>([]);
  const [loading, setLoading] = useState(Boolean(gateway));
  const [query, setQuery] = useState(initialQuery?.value ?? "");
  const [values, setValues] = useState<Readonly<Record<string, boolean | string>>>({});

  useEffect(() => {
    if (initialQuery !== undefined) setQuery(initialQuery.value);
  }, [initialQuery?.token]);

  useEffect(() => {
    if (!gateway) {
      setLoading(false);
      return;
    }
    if (!active) return;
    let disposed = false;
    let initialized = false;
    const load = (): void => {
      if (!initialized) setLoading(true);
      void gateway.list().then(items => {
        if (disposed) return;
        initialized = true;
        setPlugins(items);
        setValues(prev => {
          const next: Record<string, boolean | string> = {...prev};
          for (const plugin of items) {
            const persisted = readPersistedPluginSettings(plugin.id);
            for (const [key, value] of Object.entries(persisted)) {
              const stateKey = `${plugin.id}:${key}`;
              if (!(stateKey in next)) next[stateKey] = value;
            }
          }
          return next;
        });
      }).catch(() => undefined).finally(() => {
        if (!disposed) {
          initialized = true;
          setLoading(false);
        }
      });
    };
    load();
    const unsubscribe = gateway.subscribe?.(load);
    return () => {disposed = true; unsubscribe?.();};
  }, [active, gateway]);

  const updatePluginSetting = (pluginId: string, settingKey: string, nextValue: boolean | string): void => {
    const stateKey = `${pluginId}:${settingKey}`;
    setValues(prev => {
      const updated = {...prev, [stateKey]: nextValue};
      const pluginPayload: Record<string, boolean | string> = {...readPersistedPluginSettings(pluginId), [settingKey]: nextValue};
      writePersistedPluginSettings(pluginId, pluginPayload);
      return updated;
    });
  };

  const trimmed = query.trim();
  const exactMatch = /^@ext:([^\s]+)$/iu.exec(trimmed);
  const exactId = exactMatch?.[1]?.toLowerCase();
  const keyword = trimmed.toLowerCase();

  const matched = plugins.filter(plugin => {
    if (exactId !== undefined) return plugin.id.toLowerCase() === exactId;
    if (!keyword) return true;
    const settingText = (plugin.settings ?? []).map(item => `${item.title} ${item.description ?? ""} ${item.key}`).join(" ");
    return `${plugin.name} ${plugin.id} ${plugin.description} ${settingText}`.toLowerCase().includes(keyword);
  });

  return <>
    <header className="settings-page-heading plugin-settings-heading">
      <div><h2>插件</h2><p>按插件搜索并调整已安装插件的专属配置项。</p></div>
      <button type="button" className="primary-button" onClick={onOpenPluginHub}>打开插件中心</button>
    </header>
    <div className="plugin-settings-toolbar">
      <label className="plugin-settings-search">
        <Search size={16} aria-hidden="true" />
        <input
          aria-label="搜索插件配置"
          placeholder="搜索插件名称、配置项，或输入 @ext:标识符 精确匹配…"
          value={query}
          onChange={event => setQuery(event.target.value)}
        />
        {query && (
          <button type="button" aria-label="清空插件配置搜索" style={{border: 0, background: "transparent", cursor: "pointer", padding: 2}}
            onClick={() => setQuery("")}>
            <X size={14} />
          </button>
        )}
      </label>
    </div>
    {loading && plugins.length === 0 ? (
      <PluginSettingsDirectorySkeleton />
    ) : matched.length === 0 ? (
      <p className="settings-empty">{plugins.length === 0 ? "尚未安装插件。" : "没有匹配的插件配置。"}</p>
    ) : matched.map(plugin => (
      <section className="settings-section" key={plugin.id}>
        <h3>{plugin.name} <span style={{fontWeight: 400, fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace", fontSize: "var(--ui-font-meta)", color: "var(--settings-muted)"}}>{plugin.id}</span></h3>
        {plugin.settings && plugin.settings.length > 0 ? (
          <SettingGroup label={plugin.name}>
            {plugin.settings.map(item => {
              const stateKey = `${plugin.id}:${item.key}`;
              const current = values[stateKey] ?? item.value;
              return (
                <SettingRow key={item.key} title={item.title} {...(item.description ? {description: item.description} : {})}>
                  {item.kind === "boolean" ? (
                    <Switch
                      checked={Boolean(current)}
                      aria-label={item.title}
                      onChange={event => updatePluginSetting(plugin.id, item.key, event.target.checked)}
                    />
                  ) : (
                    <input
                      aria-label={item.title}
                      value={String(current)}
                      onChange={event => updatePluginSetting(plugin.id, item.key, event.target.value)}
                    />
                  )}
                </SettingRow>
              );
            })}
          </SettingGroup>
        ) : (
          <p className="settings-empty">此插件未提供可配置项。</p>
        )}
      </section>
    ))}
  </>;
}

export const SettingsWorkspace = memo(function SettingsWorkspace({ onOpenApiSettings, onOpenPluginHub, pluginSettingsRequest, active: visible = true, browserCaptureAvailable = false, pluginManagement, pluginManagementPreview = false }: {
  readonly onOpenApiSettings: (trigger: HTMLButtonElement) => void;
  readonly onOpenPluginHub?: () => void;
  readonly pluginSettingsRequest?: {readonly pluginId: string; readonly token: number};
  readonly active?: boolean;
  readonly pluginManagement?: PluginManagementViewGateway;
  readonly pluginManagementPreview?: boolean;
  /** App supplies availability; the shared settings tree does not load a plugin. */
  readonly browserCaptureAvailable?: boolean;
}): React.JSX.Element {
  const [active, setActive] = useWorkspaceState<SettingsPage>("settings-page","general",value=>pages.some(page=>page.id===value)?value as SettingsPage:"general");
  const [visited, setVisited] = useState<readonly SettingsPage[]>([active]);
  const [query, setQuery] = useWorkspaceState("settings-query","",workspaceString);
  const { mode: themeMode, setMode: setThemeMode } = useThemeMode();
  const matches = pages.filter(page => `${page.label} ${page.description}`.toLowerCase().includes(query.trim().toLowerCase()));
  const choose = (page: SettingsPage): void => {
    setActive(page);
    setVisited(current => current.includes(page) ? current : [...current, page]);
  };
  useEffect(() => {
    if (!pluginSettingsRequest) return;
    setActive("plugins");
    setVisited(current => current.includes("plugins") ? current : [...current, "plugins"]);
  }, [pluginSettingsRequest?.token]);
  return <section className="settings-workspace" aria-label="设置">
    <aside className="settings-navigation">
      <h1>设置</h1>
      <label className="settings-search"><Search size={16} aria-hidden="true" />
        <input type="search" aria-label="搜索设置" placeholder="搜索设置" value={query} onChange={event => setQuery(event.target.value)} /></label>
      <nav aria-label="设置分类">{matches.map(page => <button key={page.id} type="button" aria-current={active === page.id ? "page" : undefined}
        onClick={() => choose(page.id)}><page.icon size={18} strokeWidth={1.7} aria-hidden="true" />{page.label}</button>)}</nav>
      {matches.length === 0 && <p className="settings-search-empty">没有匹配的设置</p>}
    </aside>
    <div className="settings-content">
      {visited.map(page => <div className="settings-page" key={page} hidden={active !== page}>
        {page === "general" && <>
          <header className="settings-page-heading"><h2>常规</h2><p>管理应用的基础配置与运行信息。</p></header>
          <section className="settings-section"><h3>外观</h3>
            <SettingGroup label="外观"><SettingRow title="外观" description="选择浅色、深色主题，或跟随系统外观自动切换。">
              <ToggleGroup
                type="single"
                variant="outline"
                size="sm"
                spacing={0}
                value={themeMode}
                onValueChange={next => {
                  if (isThemeMode(next)) setThemeMode(next);
                }}
                aria-label="外观模式"
              >
                <UiTooltip content="浅色">
                  <ToggleGroupItem value="light" aria-label="浅色">
                    <Sun className="size-3.5" aria-hidden="true" />
                  </ToggleGroupItem>
                </UiTooltip>
                <UiTooltip content="深色">
                  <ToggleGroupItem value="dark" aria-label="深色">
                    <Moon className="size-3.5" aria-hidden="true" />
                  </ToggleGroupItem>
                </UiTooltip>
                <UiTooltip content="跟随系统">
                  <ToggleGroupItem value="system" aria-label="跟随系统">
                    <Monitor className="size-3.5" aria-hidden="true" />
                  </ToggleGroupItem>
                </UiTooltip>
              </ToggleGroup>
            </SettingRow></SettingGroup>
          </section>
          <section className="settings-section"><h3>AI 与模型</h3>
            <SettingGroup label="AI 与模型"><SettingRow title="AI API 设置" description="管理 Provider、账号、模型目录与功能路由。">
              <button type="button" onClick={event => onOpenApiSettings(event.currentTarget)}>管理</button>
            </SettingRow></SettingGroup>
          </section>
          <section className="settings-section"><h3>关于应用</h3>
            <SettingGroup label="关于应用">
              <SettingRow title="应用版本"><span>{__APP_VERSION__}</span><AppUpdateControl/></SettingRow>
              <SettingRow title="运行环境"><span>{isDesktopRuntime() ? "Electron 2 · 本地桌面" : "浏览器预览"}</span></SettingRow>
              <SettingRow title="数据存储" description={isDesktopRuntime() ? "数据保存在本机应用数据目录。" : "浏览器数据与桌面应用隔离保存。"}>
                <span>{isDesktopRuntime() ? "SQLite" : storageBackend(getAppRuntime().storage)}</span>
              </SettingRow>
            </SettingGroup>
          </section>
        </>}
        {page === "plugins" && (onOpenPluginHub ? (
          <PluginSettingsDirectory
            {...(pluginManagement ? {gateway: pluginManagement} : {})}
            active={visible && active === "plugins"}
            {...(pluginSettingsRequest ? {initialQuery: {value: `@ext:${pluginSettingsRequest.pluginId}`, token: pluginSettingsRequest.token}} : {})}
            onOpenPluginHub={onOpenPluginHub}
          />
        ) : <PluginManagementSettings {...(pluginManagement ? {gateway: pluginManagement} : {})} active={visible && active === "plugins"} preview={pluginManagementPreview}/>)}
        {page === "shortcuts" && <KeyboardShortcutSettings />}
        {page === "resources" && <AgentResourceSettings active={visible && active === "resources"} />}
        {page === "services" && <><header className="settings-page-heading"><h2>本地服务</h2><p>管理文献解析与浏览器采集连接。</p></header>
          <Suspense fallback={<ServicesSettingsSkeleton />}><DoclingSettings active={visible && active === "services"} onManageModels={() => { setQuery(""); choose("storage"); }} />{browserCaptureAvailable
            ? <BrowserConnectorSettings active={visible && active === "services"} />
            : <section className="settings-section"><h3>浏览器文献采集</h3><p role="status">browser_capture_unavailable：当前未装配文献管理插件，浏览器采集连接暂不可用；原设置与已采集资源保留。</p></section>}</Suspense></>}
        {page === "storage" && <Suspense fallback={<LocalStorageSettingsSkeleton />}><LocalStorageSettings active={visible && active === "storage"} /></Suspense>}
        {page === "advanced" && <><header className="settings-page-heading"><h2>高级</h2><p>开发与调试选项。</p></header><DeveloperModeSettings /><PreviewDataSettings /></>}
      </div>)}
    </div>
  </section>;
});
