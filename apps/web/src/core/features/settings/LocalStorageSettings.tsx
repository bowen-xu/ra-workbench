import { SettingGroup, SettingRow, SettingsHint } from "./SettingsLayout";
import { Button, Progress, Skeleton } from "../../public/ui";
import { useNotificationState } from "../../services/useNotificationState";
import { hasPlatformCapabilities } from "../../runtime/appRuntime";
import { useCallback, useEffect, useMemo, useState } from "react";
import { isDesktopRuntime } from "../../runtime/platformCore";
import type { DictionaryDownloadStatus } from "@research-assistant/core/dictionary";
import type { ContentGcRunReport, ContentStorageReport } from "@research-assistant/data";

import { getContentStorageGateway } from "../../services/contentStorageGateway";
import {
  dictionaryStageDescription,
  dictionaryStageTitle,
  getDictionaryDownloadGateway,
  isDictionaryDownloadActive,
} from "../../services/dictionaryDownloadCoordinator";
import { getDoclingGateway, type DoclingModelStorage } from "../../services/doclingGateway";
import { doclingErrorMessage } from "../../services/doclingError";

function formatBytes(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return "0 B";
  const units = ["B", "KiB", "MiB", "GiB", "TiB"];
  const index = Math.min(Math.floor(Math.log(value) / Math.log(1024)), units.length - 1);
  return `${(value / 1024 ** index).toLocaleString("zh-CN", { maximumFractionDigits: index === 0 ? 0 : 1 })} ${units[index]}`;
}

function errorMessage(reason: unknown): string {
  if (typeof reason === "object" && reason !== null && "message" in reason) {
    return String((reason as { readonly message: unknown }).message);
  }
  return reason instanceof Error ? reason.message : String(reason);
}

export function LocalStorageSettings({ active = true }: { readonly active?: boolean }): React.JSX.Element {
  const gateway = useMemo(() => getContentStorageGateway(), []);
  const modelsGateway = useMemo(() => getDoclingGateway(), []);
  const dictionaryGateway = useMemo(() => getDictionaryDownloadGateway(), []);
  const [models, setModels] = useState<DoclingModelStorage>();
  const [dictionaryStatus, setDictionaryStatus] = useState<DictionaryDownloadStatus>();
  const [report, setReport] = useState<ContentStorageReport>();
  const [action, setAction] = useState<"idle" | "scan" | "clean" | "models" | "dictionary">("idle");
  const [includeGracePeriod, setIncludeGracePeriod] = useState(false);
  const [result, setResult] = useState<ContentGcRunReport>();
  const [, setNotice] = useNotificationState("info");
  const [, setError] = useNotificationState("error");

  const refresh = useCallback(async (): Promise<void> => {
    const [content, resources, dictStatus] = await Promise.all([
      gateway.getReport(),
      modelsGateway.getModelStorage(),
      dictionaryGateway.getStatus().catch(() => undefined),
    ]);
    setReport(content);
    setModels(resources);
    if (dictStatus !== undefined) setDictionaryStatus(dictStatus);
  }, [gateway, modelsGateway, dictionaryGateway]);

  useEffect(() => {
    if (!active) return;
    void refresh().catch((reason: unknown) => setError(errorMessage(reason)));
  }, [active, refresh]);

  useEffect(() => {
    if (!active) return;
    return dictionaryGateway.subscribeStatus(next => {
      setDictionaryStatus(prev => {
        const wasActive = isDictionaryDownloadActive(prev?.state);
        if ((wasActive && !isDictionaryDownloadActive(next.state)) || prev?.installedBytes !== next.installedBytes) {
          void gateway.getReport().then(setReport).catch(() => undefined);
        }
        return next;
      });
    });
  }, [active, dictionaryGateway, gateway]);

  useEffect(() => {
    if (!active) return;
    const timer = window.setInterval(() => { void refresh().catch(reason => setError(errorMessage(reason))); }, 5000);
    return () => window.clearInterval(timer);
  }, [active, refresh]);

  async function startDictionaryDownload(): Promise<void> {
    setError(undefined);
    setNotice(undefined);
    try {
      const next = await dictionaryGateway.startDownload();
      setDictionaryStatus(next);
    } catch (reason: unknown) {
      setError(errorMessage(reason));
    }
  }

  async function cancelDictionaryDownload(): Promise<void> {
    try {
      await dictionaryGateway.cancelDownload();
    } catch (reason: unknown) {
      setError(errorMessage(reason));
    }
  }

  async function deleteDictionary(): Promise<void> {
    const versionLabel = dictionaryStatus?.installedVersion ?? "ecdict-v3";
    if (!window.confirm(`删除本机离线词库（${versionLabel}）并释放空间？\n\n删除后，文献离线查词与拼写检查将暂停，再次使用时可随时按需重新下载。个人词典不受影响。`)) return;
    setAction("dictionary");
    setError(undefined);
    setNotice(undefined);
    try {
      const next = await dictionaryGateway.deleteDictionary();
      setDictionaryStatus(next);
      await refresh();
      setNotice("离线词库已删除，空间已释放；再次使用时可重新下载。");
    } catch (reason: unknown) {
      setError(errorMessage(reason));
      await refresh().catch(() => undefined);
    } finally {
      setAction("idle");
    }
  }

  async function deleteModels(): Promise<void> {
    if (!window.confirm("删除本机全部 Docling 模型并释放空间？\n\n将断开本客户端；其他客户端或解析任务使用中时不会删除。已保存的解析结果保留，再次解析前需重新下载模型。开发版和正式版共用这些模型。")) return;
    setAction("models");
    try {
      await modelsGateway.deleteModels();
      await refresh();
      setNotice("Docling 模型已删除，空间已释放；再次解析前请重新下载模型。");
    } catch (reason) { setError(doclingErrorMessage(reason)); await refresh().catch(() => undefined); }
    finally { setAction("idle"); }
  }

  async function scan(): Promise<void> {
    setAction("scan");
    setError(undefined);
    setNotice(undefined);
    try {
      const marked = await gateway.scan();
      await refresh();
      setNotice(`扫描完成，新增 ${marked.toLocaleString("zh-CN")} 个候选对象。`);
    } catch (reason: unknown) {
      setError(errorMessage(reason));
    } finally {
      setAction("idle");
    }
  }

  async function clean(): Promise<void> {
    if (includeGracePeriod && !window.confirm(
      "确定同时清理宽限期内的无引用对象吗？\n\n仍被正文、历史、文献或稿件引用的内容不会删除；无引用对象将立即永久释放。",
    )) return;
    setAction("clean");
    setError(undefined);
    setNotice(undefined);
    try {
      const nextResult = await gateway.clean(includeGracePeriod);
      setResult(nextResult);
      await refresh();
      const activeCacheNote = nextResult.cleanupWarnings?.includes("docling_page_cache_active_skipped")
        ? "；进行中的 Docling 解析任务缓存已保留"
        : "";
      setNotice(`清理完成，释放 ${formatBytes(nextResult.deletedBytes)}（${nextResult.deletedObjectCount.toLocaleString("zh-CN")} 个对象${activeCacheNote}）。`);
    } catch (reason: unknown) {
      const message = errorMessage(reason);
      setError(message.includes("取消") ? "清理已取消，已完成的原子步骤保持一致。" : message);
      await refresh().catch(() => undefined);
    } finally {
      setAction("idle");
    }
  }

  async function cancel(): Promise<void> {
    if (await gateway.cancel()) setNotice("已请求取消；当前原子步骤完成后停止。");
  }

  const categories = report === undefined ? [] : [
    { label: "当前内容", bytes: report.currentReferencedBytes, color: "#658970" },
    { label: "历史版本", bytes: report.historyOnlyBytes, color: "#9aac88" },
    { label: "宽限期内", bytes: report.graceBytes, color: "#b8c8b7" },
    { label: "可回收", bytes: report.reclaimableBytes, color: "#b3b98c" },
  ];
  const categorized = categories.reduce((sum, item) => sum + item.bytes, 0);
  const pageCacheBytes = models?.pageCacheBytes ?? 0;
  const dictionaryBytes = dictionaryStatus?.installedBytes ?? 0;
  if (report && report.totalBytes > categorized) categories.push({ label: "其他对象", bytes: report.totalBytes - categorized, color: "#c9c9ba" });
  if (models) {
    categories.push({ label: "Docling 模型", bytes: models.totalBytes, color: "#8a9fac" });
    categories.push({ label: "Docling 解析缓存", bytes: pageCacheBytes, color: "#c2a878" });
  }
  if (dictionaryStatus) {
    categories.push({ label: "离线词库", bytes: dictionaryBytes, color: "#7f9687" });
  }
  const totalBytes = (report?.totalBytes ?? 0) + (models?.totalBytes ?? 0) + pageCacheBytes + dictionaryBytes;
  const denominator = Math.max(totalBytes, categorized, 1);
  const overviewLoading = report === undefined || models === undefined;
  const dictionaryDownloading = isDictionaryDownloadActive(dictionaryStatus?.state);
  const dictionaryUpgradeAvailable = dictionaryStatus?.state === "ready"
    && dictionaryStatus.source === "local"
    && dictionaryStatus.installedVersion === "ecdict-v2";
  const dictionaryTitle = `离线词库 (${dictionaryStatus?.installedVersion ?? "ecdict-v3"})`;
  const dictionaryDescription = dictionaryStatus === undefined
    ? undefined
    : dictionaryDownloading
      ? `${dictionaryStageTitle(dictionaryStatus)}${dictionaryStageDescription(dictionaryStatus) ? ` · ${dictionaryStageDescription(dictionaryStatus)}` : ""}`
      : dictionaryStatus.state === "ready"
        ? `${formatBytes(dictionaryStatus.installedBytes)}${dictionaryStatus.installedVersion ? ` · ${dictionaryStatus.installedVersion}` : ""}${dictionaryStatus.source === "bundled" ? " · 应用内置" : " · 本地已安装"}${dictionaryUpgradeAvailable ? " · 可升级为紧凑词库（ecdict-v3），释放约 290 MB 空间" : ""}`
        : dictionaryStatus.state === "failed"
          ? `下载失败：${dictionaryStatus.lastError ?? "请检查本地资源服务连接后重试"}`
          : dictionaryStatus.state === "cancelled"
            ? "0 B · 已中止下载 · 可重新下载"
            : "0 B · 未安装 · 离线查词与拼写检查按需下载";
  return <section className="settings-card local-storage-settings">
    <h2>本地存储</h2><p>管理保存在这台设备上的图片、附件、历史版本、解析缓存和模型资源。</p>
    {report?.isLowDiskSpace && <div className="storage-banner warning" role="alert">磁盘可用空间偏低。建议先扫描并清理到期对象。</div>}
    <section className="settings-storage-overview" aria-busy={overviewLoading || undefined}>
      <h3>当前设备</h3><p>{hasPlatformCapabilities() ? "内容保存在本机，按引用状态分类。" : "浏览器存储显示当前适配器的用量估算，自动回收只在桌面应用中运行。"}</p>
      <div className="settings-storage-total"><div className="settings-storage-summary">
        {overviewLoading ? (
          <div role="status" className="space-y-2">
            <span className="sr-only">正在读取存储报告…</span>
            <Skeleton aria-hidden="true" className="h-5 w-36 rounded-md bg-foreground/[0.07] dark:bg-muted" />
            <Skeleton aria-hidden="true" className="h-4 w-44 rounded-md bg-foreground/[0.07] dark:bg-muted" />
          </div>
        ) : <>
          <strong>{`${formatBytes(totalBytes)} 已使用`}</strong>
          <span className="settings-storage-available">{isDesktopRuntime() ? "磁盘可用空间" : "站点可用配额"} {formatBytes(report.availableBytes)}</span>
        </>}
      </div><button type="button" disabled={action !== "idle"} onClick={() => void refresh().catch(reason => setError(errorMessage(reason)))}>刷新</button></div>
      <div className="settings-capacity-bar" role="img" aria-label={overviewLoading ? "正在读取存储容量分布" : totalBytes ? "存储容量分布，分类数值见下方图例" : "尚无存储对象"}>
        {overviewLoading
          ? <Skeleton aria-hidden="true" className="h-full w-full rounded-[10px] bg-foreground/[0.07] dark:bg-muted" />
          : categories.filter(item => item.bytes > 0).map(item => <span key={item.label} style={{ width: `${item.bytes / denominator * 100}%`, background: item.color }} />)}
      </div>
      <div className="settings-storage-legend">
        {overviewLoading
          ? [0, 1, 2, 3].map(index => (
            <div key={index} aria-hidden="true">
              <span>
                <Skeleton aria-hidden="true" className="size-2.5 rounded-full bg-foreground/[0.07] dark:bg-muted" />
                <Skeleton aria-hidden="true" className="h-3.5 w-16 rounded-md bg-foreground/[0.07] dark:bg-muted" />
              </span>
              <Skeleton aria-hidden="true" className="h-3.5 w-14 rounded-md bg-foreground/[0.07] dark:bg-muted" />
            </div>
          ))
          : categories.map(item => <div key={item.label}><span><i style={{ background: item.color }} />{item.label}</span><strong>{formatBytes(item.bytes)}</strong></div>)}
      </div>
    </section>
    <SettingGroup label="模型资源">
      <SettingRow
        title="Docling FP32 模型"
        {...(models
          ? { description: `${formatBytes(models.totalBytes)}${models.installedVersion ? ` · ${models.installedVersion}` : " · 未安装可用模型"} · 开发版与正式版共用` }
          : { details: <div role="status" className="mt-1.5"><span className="sr-only">正在读取模型占用…</span><Skeleton aria-hidden="true" className="h-4 w-56 rounded-md" /></div> })}
      >
        <button type="button" disabled={action !== "idle" || !models?.totalBytes || models.downloading || !hasPlatformCapabilities()} onClick={() => void deleteModels()}>{action === "models" ? "正在删除…" : "删除模型"}</button>
      </SettingRow>
      <SettingRow
        title={dictionaryTitle}
        {...(dictionaryStatus
          ? {
            ...(dictionaryDescription ? { description: dictionaryDescription } : {}),
            ...(dictionaryDownloading
              ? { details: <div className="mt-2 max-w-xs"><Progress value={dictionaryStatus.progressPercent} aria-label="离线词库下载进度" /></div> }
              : {}),
          }
          : { details: <div role="status" className="mt-1.5"><span className="sr-only">正在读取词库占用…</span><Skeleton aria-hidden="true" className="h-4 w-56 rounded-md" /></div> })}
      >
        {dictionaryDownloading ? (
          <Button type="button" variant="outline" size="sm" disabled={action === "dictionary"} onClick={() => void cancelDictionaryDownload()}>中止</Button>
        ) : dictionaryStatus?.state === "ready" ? (
          <div className="flex items-center gap-2">
            {dictionaryUpgradeAvailable && (
              <Button type="button" variant="secondary" size="sm" disabled={action !== "idle" || !hasPlatformCapabilities()} onClick={() => void startDictionaryDownload()}>升级为紧凑词库</Button>
            )}
            <Button type="button" variant="outline" size="sm" disabled={action !== "idle" || dictionaryStatus.source !== "local" || !hasPlatformCapabilities()} onClick={() => void deleteDictionary()}>{action === "dictionary" ? "正在删除…" : "删除词库"}</Button>
          </div>
        ) : (
          <Button type="button" variant="secondary" size="sm" disabled={action !== "idle" || !hasPlatformCapabilities()} onClick={() => void startDictionaryDownload()}>下载词库</Button>
        )}
      </SettingRow>
    </SettingGroup>
    <div className="settings-panel-gap"><SettingGroup label="存储清理">
      <SettingRow title="扫描可回收空间" description="检查已不再被正文或保留历史引用的对象。"><button disabled={action !== "idle" || !hasPlatformCapabilities()} onClick={() => void scan()} type="button">{action === "scan" ? "正在扫描…" : "扫描"}</button></SettingRow>
      <SettingRow title="清理到期对象与缓存" description={report ? `当前可回收 ${formatBytes(report.reclaimableBytes)} · ${report.reclaimableObjectCount.toLocaleString("zh-CN")} 个对象${pageCacheBytes > 0 ? ` · Docling 解析缓存 ${formatBytes(pageCacheBytes)}` : ""}` : "读取报告后可清理到期对象与解析缓存。"}><button className="settings-primary" disabled={action !== "idle" || !hasPlatformCapabilities()} onClick={() => void clean()} type="button">{action === "clean" ? "正在清理…" : "清理"}</button></SettingRow>
      <SettingRow title="同时清理宽限期内的无引用对象" description="提前释放空间，执行时需再次确认。"><input aria-label="同时清理宽限期内的无引用对象（需再次确认）" className="settings-switch" role="switch" checked={includeGracePeriod} disabled={action !== "idle" || !hasPlatformCapabilities()} onChange={event => setIncludeGracePeriod(event.target.checked)} type="checkbox" /></SettingRow>
      {(action === "scan" || action === "clean") && <SettingRow title="当前任务" description="请求停止后，已完成的原子步骤保持一致。"><button onClick={() => void cancel()} type="button">取消</button></SettingRow>}
    </SettingGroup></div>
    <div className="settings-panel-gap"><SettingGroup label="历史与状态">
      <SettingRow title={<span className="settings-title-with-hint">笔记历史 <SettingsHint label="历史版本保留规则">未固定的自动保存历史保留 14 天；手动、导入、恢复和结构历史保留 30 天。固定版本不会自动裁剪。</SettingsHint></span>} description="查看和管理保留的历史版本。"><button onClick={() => window.dispatchEvent(new Event("research-assistant:open-notes"))} type="button">前往笔记历史</button></SettingRow>
      <SettingRow title="最近清理"><span>{report?.lastSweepAt ? new Date(report.lastSweepAt).toLocaleString("zh-CN") : "尚未清理"}</span></SettingRow>
    </SettingGroup></div>
    {result !== undefined && result.prunedRevisionCount > 0 && <p className="storage-footnote">本次按保留策略裁剪了 {result.prunedRevisionCount.toLocaleString("zh-CN")} 条未固定历史版本。</p>}
  </section>;
}
