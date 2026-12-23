import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  dictionaryWordForms, isDictionaryQuery, normalizeDictionaryQuery,
  type DictionaryDownloadGateway, type DictionaryDownloadState, type DictionaryDownloadStatus,
  type DictionaryGateway, type DictionaryResult, type WordExplanation, type WordExplanationRequest, type WordExplanationGateway,
} from "@research-assistant/core/dictionary";
import { Button, Progress } from "../../public/ui";
import {
  dictionaryStageDescription, dictionaryStageTitle, getDictionaryDownloadGateway, isDictionaryDownloadActive,
} from "../../services/dictionaryDownloadCoordinator";
import { isDictionaryNotInstalledError } from "../../services/dictionaryGateway";
import { notify } from "../../services/notifications";
import "./DictionaryLookup.css";
import { WordContextExplanation } from "./WordContextExplanation";

type LookupState = { readonly kind: "idle" | "loading" | "missing" | "error" }
  | { readonly kind: "result"; readonly result: DictionaryResult };

export function DictionaryLookup({ text, gateway, downloadGateway, explanation, explaining = false, context, explanationGateway, onDeleteExplanation, deleteDisabled = false }: {
  readonly text: string;
  readonly gateway: DictionaryGateway<AbortSignal>;
  readonly downloadGateway?: DictionaryDownloadGateway;
  readonly explanation?: WordExplanation;
  readonly explaining?: boolean;
  readonly context: WordExplanationRequest;
  readonly explanationGateway?: WordExplanationGateway<AbortSignal>;
  readonly onDeleteExplanation?: () => Promise<void>;
  readonly deleteDisabled?: boolean;
}): React.JSX.Element {
  const resolvedDownloadGateway = useMemo(
    () => downloadGateway ?? getDictionaryDownloadGateway(),
    [downloadGateway],
  );
  const query = useRef(text);
  const [state, setState] = useState<LookupState>({ kind: "idle" });
  const [downloadStatus, setDownloadStatus] = useState<DictionaryDownloadStatus>();
  const stateRef = useRef<LookupState>(state);
  const downloadStatusRef = useRef<DictionaryDownloadStatus | undefined>(downloadStatus);
  const lastDownloadStateRef = useRef<DictionaryDownloadState | undefined>(undefined);
  const request = useRef<AbortController | undefined>(undefined);

  stateRef.current = state;
  downloadStatusRef.current = downloadStatus;

  const lookup = useCallback(async (value: string): Promise<void> => {
    query.current = value;
    request.current?.abort();
    const normalized = normalizeDictionaryQuery(value);
    if (!isDictionaryQuery(normalized)) {
      setState({ kind: "idle" });
      return;
    }
    const controller = new AbortController();
    request.current = controller;
    setState({ kind: "loading" });
    try {
      const result = await gateway.lookup(value, controller.signal);
      if (!controller.signal.aborted) setState({ kind: "result", result });
    } catch (error) {
      if (controller.signal.aborted) return;
      if (isDictionaryNotInstalledError(error)) {
        setState({ kind: "missing" });
        void resolvedDownloadGateway.getStatus().then(
          next => {
            if (!controller.signal.aborted) setDownloadStatus(next);
          },
          () => undefined,
        );
        void resolvedDownloadGateway.promptDownload("lookup").catch(() => undefined);
        return;
      }
      if (isDictionaryDownloadActive(downloadStatusRef.current?.state)) {
        setState({ kind: "missing" });
        return;
      }
      setState({ kind: "error" });
      notify.error(error instanceof Error ? error.message : "本地查词失败，请重试。");
    }
  }, [gateway, resolvedDownloadGateway]);

  useEffect(() => {
    void lookup(text);
    return () => request.current?.abort();
  }, [text, lookup]);

  useEffect(() => {
    return resolvedDownloadGateway.subscribeStatus(next => {
      const previous = lastDownloadStateRef.current;
      lastDownloadStateRef.current = next.state;
      setDownloadStatus(next);
      if (
        next.state === "ready"
        && (stateRef.current.kind === "missing" || isDictionaryDownloadActive(previous))
      ) {
        void lookup(query.current);
      }
    });
  }, [resolvedDownloadGateway, lookup]);

  const downloading = isDictionaryDownloadActive(downloadStatus?.state);
  const progressPercent = Math.max(0, Math.min(100, Math.round(downloadStatus?.progressPercent ?? 0)));
  const stageDetail = downloadStatus ? dictionaryStageDescription(downloadStatus) : "";

  return <section aria-label="离线词典" className="dictionary-lookup">
    {explaining && <p role="status">正在结合语境解释词义…</p>}
    {explanation && <WordContextExplanation explanation={explanation} context={context} deleteDisabled={deleteDisabled}
      {...(onDeleteExplanation ? { onDelete: onDeleteExplanation } : {})} {...(explanationGateway ? { gateway: explanationGateway } : {})} />}
    <div aria-live="polite" className="dictionary-results" aria-busy={state.kind === "loading"}>
      {state.kind === "idle" && <p>请选择一个英文单词或短语。</p>}
      {state.kind === "loading" && !downloading && <p>正在查词…</p>}
      {downloading && state.kind !== "result" && downloadStatus && <div className="dictionary-download-state" role="status">
        <div className="dictionary-download-header">
          <span>{dictionaryStageTitle(downloadStatus)}</span>
          <small>{progressPercent}%</small>
        </div>
        <Progress value={progressPercent} aria-label="离线词库下载进度" />
        <div className="dictionary-download-footer">
          {stageDetail && <small className="dictionary-download-detail">{stageDetail}</small>}
          <Button type="button" variant="outline" size="xs" onClick={() => void resolvedDownloadGateway.cancelDownload()}>中止</Button>
        </div>
      </div>}
      {!downloading && state.kind === "missing" && <div className="dictionary-download-state" role="status">
        <p>离线英文词库尚未下载</p>
        {downloadStatus?.state === "failed" && downloadStatus.lastError && <small className="dictionary-download-detail">{downloadStatus.lastError}</small>}
        {downloadStatus?.state === "cancelled" && <small className="dictionary-download-detail">已中止下载，可随时重新下载。</small>}
        <div className="dictionary-download-actions">
          <Button type="button" variant="secondary" size="xs" onClick={() => void resolvedDownloadGateway.startDownload()}>下载离线词库</Button>
        </div>
      </div>}
      {!downloading && state.kind === "error" && <button onClick={() => void lookup(query.current)} type="button">重试查词</button>}
      {state.kind === "result" && state.result.entries.length === 0 && <p>未找到“{state.result.query}”，可重新选择原形或其他拼写。</p>}
      {state.kind === "result" && (state.result.suggestions?.length ?? 0) > 0 && <div className="dictionary-suggestions" aria-label="你可能想查" data-has-match={state.result.entries.length > 0}>
        <span>你可能想查…</span><div>{state.result.suggestions?.map(suggestion => <button key={suggestion.word} type="button" onClick={() => void lookup(suggestion.word)}>
          {suggestion.word}<small>{suggestion.kind === "form" ? "形式相近" : "拼写相近"}</small>
        </button>)}</div>
      </div>}
      {state.kind === "result" && state.result.entries.map((entry, index) => <article key={`${entry.word}:${index}`}>
        <header><strong>{entry.word}</strong>{entry.phonetic && <span>/{entry.phonetic}/</span>}</header>
        {normalizeDictionaryQuery(entry.word) !== state.result.query && <small>“{state.result.query}”的词形回查结果</small>}
        {entry.translation && <p>{entry.translation.replace(/\\n/g, "\n")}</p>}
        {entry.definition && <details><summary>英文释义</summary><p>{entry.definition.replace(/\\n/g, "\n")}</p></details>}
        {dictionaryWordForms(entry.exchange).length > 0 && <div className="dictionary-word-forms">
          {dictionaryWordForms(entry.exchange).map((form, formIndex) => <button key={`${form.label}:${formIndex}`} type="button"
            onClick={() => void lookup(form.word)}>{form.label} · {form.word}</button>)}
        </div>}
      </article>)}
    </div>
  </section>;
}
