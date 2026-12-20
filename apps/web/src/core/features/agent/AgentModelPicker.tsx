import { Popover } from "../../components/overlay/OverlayPopup";
import { Composite, CompositeItem, CompositeProvider, PopoverDisclosure, PopoverProvider, usePopoverStore } from "@ariakit/react";
import type { LlmModelDescriptor, LlmProviderId, LlmReasoningEffort } from "@research-assistant/core/ai";
import { ArrowLeft, Brain, Check, ChevronDown, ChevronRight, RotateCcw, Search, SearchX, X, Zap } from "lucide-react";
import { useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { ControlHint } from "../../components/ControlHint";
import {
  Button,
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
  ScrollArea,
  Separator,
  Skeleton,
  cn,
} from "../../public/ui";
import "./AgentModelPicker.css";

export interface AgentModelProviderGroup {
  readonly providerId: LlmProviderId;
  readonly displayName: string;
  readonly models: readonly LlmModelDescriptor[];
  readonly loading?: boolean;
}

interface AgentModelPickerProps {
  readonly disabled: boolean;
  readonly label: string;
  readonly modelLabel: string;
  readonly title: string;
  readonly providerId?: LlmProviderId | undefined;
  readonly modelId?: string | undefined;
  readonly models: readonly LlmModelDescriptor[];
  readonly providerGroups?: readonly AgentModelProviderGroup[] | undefined;
  readonly efforts: readonly LlmReasoningEffort[];
  readonly effort?: LlmReasoningEffort | undefined;
  readonly isDefault: boolean;
  readonly canUseDefault: boolean;
  readonly openAi: boolean;
  readonly supportsFastMode: boolean;
  readonly fastMode: boolean;
  readonly onDefault: () => void;
  readonly onReset: () => void;
  readonly onModel: (modelId: string) => void;
  readonly onProviderModel?: ((providerId: LlmProviderId, modelId: string) => void) | undefined;
  readonly onEffort: (effort: LlmReasoningEffort) => void;
  readonly onFastMode: (fastMode: boolean) => void;
}
const effortLabels: Record<string, string> = {
  none: "None",
  minimal: "Minimal",
  low: "Low",
  medium: "Medium",
  high: "High",
  xhigh: "Extra high",
  max: "Max",
};

function effortLabel(effort: LlmReasoningEffort): string {
  return effortLabels[effort] ?? effort;
}
/** Shared production presentation; both native and mock gateways feed this picker. */
export function AgentModelPicker(props: AgentModelPickerProps): React.JSX.Element {
  const [open, setOpenState] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const dismissedOutside = useRef(false);
  const [editingTrigger, setEditingTrigger] = useState<{
    readonly width: number;
    readonly compact: boolean;
    readonly modelLabel: string;
    readonly effort: LlmReasoningEffort | undefined;
    readonly fastMode: boolean;
  }>();
  const resolvedEffort =
    props.effort !== undefined && props.efforts.includes(props.effort)
      ? props.effort
      : props.efforts[0];
  function setOpen(nextOpen: boolean): void {
    if (nextOpen && !open && trigger.current) {
      dismissedOutside.current = false;
      setFilterQuery("");
      setEditingTrigger({
        width: trigger.current.getBoundingClientRect().width,
        compact: trigger.current.classList.contains("is-compact"),
        modelLabel: props.modelLabel,
        effort: resolvedEffort,
        fastMode: props.fastMode,
      });
    } else if (!nextOpen) {
      setEditingTrigger(undefined);
      setFilterQuery("");
    }
    setOpenState(nextOpen);
  }
  const [view, setView] = useState<"effort" | "models">("effort");
  const [filterQuery, setFilterQuery] = useState("");
  const container = useRef<HTMLDivElement>(null);
  const label = useRef<HTMLSpanElement>(null);
  const [compact, setCompact] = useState(false);
  const popover = usePopoverStore({
    placement: (editingTrigger?.compact ?? compact) ? "top-end" : "top",
    open,
    setOpen,
  });
  useLayoutEffect(() => {
    if (!open)
      return;
    const ownerDocument = trigger.current?.ownerDocument;
    if (!ownerDocument)
      return;
    const dismiss = (event: PointerEvent) => {
      const { contentElement, disclosureElement } = popover.getState();
      const path = event.composedPath();
      if (!contentElement || path.includes(contentElement) || (disclosureElement && path.includes(disclosureElement))) {
        return;
      }
      // Resize handles capture the pointer and may prevent click/focus events.
      // Finish selection before their handlers run, without consuming the gesture.
      dismissedOutside.current = true;
      popover.hide();
    };
    ownerDocument.addEventListener("pointerdown", dismiss, true);
    return () => ownerDocument.removeEventListener("pointerdown", dismiss, true);
  }, [open, popover]);
  const [rightPadding, setRightPadding] = useState(12);
  useLayoutEffect(() => {
    if (!open)
      return;
    const composer = container.current?.closest(".agent-reference-anchor");
    const send = composer?.querySelector(".agent-send, [data-agent-send], .note-agent-send");
    if (!composer || !send)
      return;
    const measure = () => setRightPadding(Math.max(12, window.innerWidth - send.getBoundingClientRect().right));
    const observer = new ResizeObserver(measure);
    observer.observe(composer);
    observer.observe(send);
    window.addEventListener("resize", measure);
    measure();
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, [open]);
  const [preferredWidth, setPreferredWidth] = useState<number>();
  useLayoutEffect(() => {
    const host = container.current, content = label.current;
    if (!host || !content)
      return;
    const measure = () => {
      if (open)
        return;
      const width = content.getBoundingClientRect().width + 20;
      if (width <= 20)
        return;
      setPreferredWidth(width);
      setCompact(host.getBoundingClientRect().width + .5 < width);
    };
    const observer = new ResizeObserver(measure);
    observer.observe(host);
    observer.observe(content);
    measure();
    return () => observer.disconnect();
  }, [open, props.modelLabel, props.effort, props.fastMode, props.openAi]);
  const modelButton = useRef<HTMLButtonElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const optionsRef = useRef<HTMLDivElement>(null);
  const hasEffort = props.efforts.length > 0 && resolvedEffort !== undefined;
  const effortIndex = hasEffort ? Math.max(0, props.efforts.indexOf(resolvedEffort)) : 0;
  const progress = props.efforts.length > 1 ? effortIndex / (props.efforts.length - 1) * 100 : 0;
  const showingModels = view === "models" || !props.openAi;
  const selectingEffort = open && !showingModels;
  const triggerWidth = editingTrigger?.width ?? preferredWidth;
  const triggerCompact = editingTrigger?.compact ?? compact;
  const triggerEffort = editingTrigger ? editingTrigger.effort : resolvedEffort;
  const handleEffortIndex = (rawIndex: string): void => {
    const effort = props.efforts[Number(rawIndex)];
    if (effort && effort !== resolvedEffort) {
      props.onEffort(effort);
    }
  };
  const selectModel = (modelId: string, targetProviderId?: LlmProviderId): void => {
    if (targetProviderId !== undefined && props.onProviderModel) {
      props.onProviderModel(targetProviderId, modelId);
    } else {
      props.onModel(modelId);
    }
    setOpen(false);
  };
  const optionItemClassName =
    "agent-model-picker-option flex min-h-8 w-full cursor-pointer items-center justify-between gap-2 rounded-xl border-0 bg-transparent px-2.5 py-1.5 text-left text-[length:var(--ui-font-label)] text-popover-foreground transition-colors outline-none hover:bg-accent hover:text-accent-foreground data-[active-item]:bg-accent data-[active-item]:text-accent-foreground disabled:pointer-events-none disabled:opacity-45";
  return <PopoverProvider store={popover}>
  <div ref={container} className="agent-model-picker" style={triggerWidth ? { flexBasis: triggerWidth, width: triggerWidth } : undefined}>
    <ControlHint content={props.modelId === undefined ? props.title : props.openAi ? "选择强度" : "选择模型"} wrap><PopoverDisclosure store={popover} type="button" aria-label={props.label} disabled={props.disabled} ref={trigger} style={editingTrigger ? { width: editingTrigger.width } : undefined} className={`agent-model-picker-trigger${triggerCompact ? " is-compact" : ""}${selectingEffort ? " is-selecting-effort" : ""}`} onClick={() => setView(props.openAi ? "effort" : "models")}>
    <span ref={label} className="agent-model-picker-label">
    {props.openAi && (editingTrigger?.fastMode ?? props.fastMode) && <Zap aria-hidden="true" size={13} fill="currentColor"/>}
    <span className="agent-model-picker-name">{editingTrigger?.modelLabel ?? props.modelLabel}</span>
    {props.openAi && triggerEffort !== undefined && <span className="agent-model-picker-effort">{effortLabel(triggerEffort)}</span>}
    <ChevronDown aria-hidden="true" size={14}/>
    </span>
    {selectingEffort && !triggerCompact && <span className="agent-model-picker-selecting-label">选择强度<ChevronDown aria-hidden="true" size={14}/></span>}
    {triggerCompact && <Brain aria-hidden="true" size={18}/>}
    </PopoverDisclosure></ControlHint>
    <Popover portal fixed modal={false} unmountOnHide gutter={8} overflowPadding={{
    top: 12,
    bottom: 12,
    left: 12,
    right: rightPadding,
  }} fitViewport autoFocusOnHide={() => !dismissedOutside.current} aria-label={showingModels ? "选择模型" : "模型和推理强度"} className={cn(
    "agent-model-picker-popover rounded-2xl border border-border bg-popover text-[length:var(--ui-font-label)] text-popover-foreground shadow-md outline-none",
    showingModels ? "is-model-list flex flex-col overflow-hidden p-0" : "overflow-y-auto overscroll-contain p-2.5",
  )} hideOnEscape={(event) => {
      event.stopPropagation();
      if (showingModels && filterQuery !== "") {
        event.preventDefault();
        setFilterQuery("");
        searchInputRef.current?.focus();
        return false;
      }
      if (showingModels && props.openAi) {
        setView("effort");
        modelButton.current?.focus();
        return false;
      }
      return true;
    }}>
    {showingModels ? (() => {
      const normalizedFilter = filterQuery.trim().toLowerCase();
      const matchesModel = (model: LlmModelDescriptor) =>
        normalizedFilter === ""
        || model.displayName.toLowerCase().includes(normalizedFilter)
        || model.id.toLowerCase().includes(normalizedFilter);
      const matchesGroup = (group: AgentModelProviderGroup) =>
        normalizedFilter !== ""
        && (group.displayName.toLowerCase().includes(normalizedFilter)
          || group.providerId.toLowerCase().includes(normalizedFilter));
      const useMultiProviderGroups = props.providerGroups !== undefined && props.providerGroups.length > 1;
      const totalModelCount = useMultiProviderGroups
        ? props.providerGroups.reduce((sum, group) => sum + group.models.length, 0)
        : props.models.length;
      const filteredGroups = useMultiProviderGroups
        ? props.providerGroups
            .map((group) => ({
              ...group,
              models: matchesGroup(group) ? group.models : group.models.filter(matchesModel),
            }))
            .filter((group) => normalizedFilter === "" || group.models.length > 0 || group.loading)
        : undefined;
      const filteredModels = props.models.filter(matchesModel);
      const firstFilteredMatch: { readonly providerId?: LlmProviderId; readonly modelId: string } | undefined =
        filteredGroups !== undefined
          ? (() => {
              const group = filteredGroups.find((item) => item.models.length > 0);
              const model = group?.models[0];
              return group !== undefined && model !== undefined
                ? { providerId: group.providerId, modelId: model.id }
                : undefined;
            })()
          : filteredModels[0] !== undefined
            ? { modelId: filteredModels[0].id }
            : undefined;
      const showSearchBar = totalModelCount > 0 || filterQuery !== "";
      const hasBodyContent = filteredGroups !== undefined
        ? filteredGroups.length > 0
        : filteredModels.length > 0;
      const clearSearch = (): void => {
        setFilterQuery("");
        searchInputRef.current?.focus();
      };
      const emptyState = (
        <Empty className="agent-model-picker-group-empty gap-1.5 rounded-none border-0 px-3 py-6">
          <EmptyHeader className="gap-1.5">
            <EmptyMedia variant="icon" className="mb-0 size-8 rounded-xl bg-muted/80 text-muted-foreground">
              <SearchX className="size-4" aria-hidden="true" />
            </EmptyMedia>
            <EmptyDescription className="text-[length:var(--ui-font-meta)] text-muted-foreground">
              未找到匹配的模型
            </EmptyDescription>
            {normalizedFilter !== "" && (
              <Button
                type="button"
                variant="ghost"
                size="xs"
                className="mt-1 h-6 rounded-xl px-2.5 text-[length:var(--ui-font-caption)] text-muted-foreground hover:bg-accent hover:text-foreground"
                onClick={clearSearch}
              >
                清除搜索
              </Button>
            )}
          </EmptyHeader>
        </Empty>
      );
      return <>
      <div className="agent-model-picker-header shrink-0 bg-popover">
        <div className={cn("flex items-center gap-1 px-2.5 pt-2", showSearchBar ? "pb-1.5" : "pb-2")}>
          {props.openAi && (
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              aria-label="返回推理强度"
              className="size-5 rounded-full text-muted-foreground hover:bg-accent hover:text-foreground"
              onClick={() => {
                setView("effort");
                requestAnimationFrame(() => modelButton.current?.focus());
              }}
            >
              <ArrowLeft className="size-3.5" aria-hidden="true" />
            </Button>
          )}
          <div className="agent-model-picker-title px-0.5 text-[length:var(--ui-font-caption)] font-medium text-muted-foreground select-none">
            选择模型
          </div>
        </div>
        {showSearchBar && (
          <div className="agent-model-picker-search-wrap px-2 pb-2">
            <InputGroup className="h-8 rounded-2xl border border-border/80 bg-input/50">
              <InputGroupAddon align="inline-start" className="pl-2.5 pr-0">
                <Search className="size-3.5 text-muted-foreground" aria-hidden="true" />
              </InputGroupAddon>
              <InputGroupInput
                ref={searchInputRef}
                type="text"
                role="searchbox"
                aria-label="搜索模型"
                placeholder="搜索模型…"
                value={filterQuery}
                className="h-8 px-1.5 text-[length:var(--ui-font-meta)] text-foreground placeholder:text-muted-foreground"
                onChange={(event) => setFilterQuery(event.currentTarget.value)}
                onKeyDown={(event) => {
                  if (event.key === "Escape") {
                    return;
                  }
                  if (event.key === "ArrowDown") {
                    event.preventDefault();
                    event.stopPropagation();
                    const firstOption = optionsRef.current?.querySelector<HTMLButtonElement>(
                      'button[role="menuitem"]:not(:disabled), button[role="menuitemradio"]:not(:disabled)',
                    );
                    firstOption?.focus();
                    return;
                  }
                  if (event.key === "Enter" && normalizedFilter !== "" && firstFilteredMatch !== undefined) {
                    event.preventDefault();
                    event.stopPropagation();
                    selectModel(firstFilteredMatch.modelId, firstFilteredMatch.providerId);
                    return;
                  }
                  event.stopPropagation();
                }}
              />
              {filterQuery !== "" && (
                <InputGroupAddon align="inline-end" className="pr-1">
                  <InputGroupButton
                    size="icon-xs"
                    variant="ghost"
                    aria-label="清除搜索"
                    className="size-6 rounded-full text-muted-foreground hover:bg-accent hover:text-foreground"
                    onClick={clearSearch}
                  >
                    <X className="size-3.5" aria-hidden="true" />
                  </InputGroupButton>
                </InputGroupAddon>
              )}
            </InputGroup>
          </div>
        )}
      </div>
      <Separator />
      <ScrollArea
        className="agent-model-picker-scroll flex min-h-0 flex-1 flex-col"
        viewportClassName="agent-model-picker-scroll-viewport h-auto min-h-0 flex-1 overscroll-contain p-1"
      >
      <CompositeProvider>
      <Composite ref={optionsRef} role="menu" aria-label="可用模型" className="agent-model-picker-options flex flex-col gap-0.5 outline-none">
        {normalizedFilter === "" && (
          <>
            <CompositeItem render={<button type="button"/>} role="menuitem" disabled={!props.canUseDefault} className={cn(optionItemClassName, "agent-model-picker-default")} onClick={() => {
              props.onDefault();
              setOpen(false);
            }}>
              <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                <span className="truncate font-medium">默认</span>
                <small className="truncate text-[length:var(--ui-font-caption)] font-normal text-muted-foreground">使用此功能配置的默认模型</small>
              </span>
            </CompositeItem>
            {hasBodyContent && <Separator className="my-1" />}
          </>
        )}
        {filteredGroups !== undefined
          ? (filteredGroups.length === 0
            ? emptyState
            : filteredGroups.map((group, groupIndex) => (
              <div key={group.providerId} className="flex flex-col gap-0.5">
                {groupIndex > 0 && <Separator className="my-1" />}
                <div className="agent-model-picker-group-label px-2.5 pt-1.5 pb-1 text-[length:var(--ui-font-caption)] font-medium text-muted-foreground select-none">
                  {group.displayName}
                </div>
                {group.models.length === 0
                  ? group.loading
                    ? (
                      <div className="flex flex-col gap-1 px-2 py-1" role="status" aria-busy="true">
                        <span className="sr-only">正在加载模型…</span>
                        <Skeleton aria-hidden="true" className="h-7 w-full rounded-lg" />
                        <Skeleton aria-hidden="true" className="h-7 w-11/12 rounded-lg" />
                        <Skeleton aria-hidden="true" className="h-7 w-4/5 rounded-lg" />
                      </div>
                    )
                    : <div className="px-2.5 py-1.5 text-[length:var(--ui-font-caption)] text-muted-foreground">暂无可用模型</div>
                  : group.models.map((model) => {
                    const isChecked = group.providerId === props.providerId && model.id === props.modelId;
                    return (
                      <CompositeItem
                        key={`${group.providerId}:${model.id}`}
                        render={<button type="button"/>}
                        role="menuitemradio"
                        aria-checked={isChecked}
                        className={cn(optionItemClassName, isChecked && "font-medium")}
                        onClick={() => selectModel(model.id, group.providerId)}
                      >
                        <span className="min-w-0 flex-1 truncate" title={model.displayName !== model.id ? `${model.displayName} (${model.id})` : model.displayName}>
                          {model.displayName}
                        </span>
                        {isChecked && <Check aria-hidden="true" className="size-3.5 shrink-0 text-primary" />}
                      </CompositeItem>
                    );
                  })}
              </div>
            )))
          : (filteredModels.length === 0 && normalizedFilter !== ""
            ? emptyState
            : filteredModels.map((model) => {
              const isChecked = model.id === props.modelId;
              return (
                <CompositeItem
                  key={model.id}
                  render={<button type="button"/>}
                  role="menuitemradio"
                  aria-checked={isChecked}
                  className={cn(optionItemClassName, isChecked && "font-medium")}
                  onClick={() => selectModel(model.id)}
                >
                  <span className="min-w-0 flex-1 truncate" title={model.displayName !== model.id ? `${model.displayName} (${model.id})` : model.displayName}>
                    {model.displayName}
                  </span>
                  {isChecked && <Check aria-hidden="true" className="size-3.5 shrink-0 text-primary" />}
                </CompositeItem>
              );
            }))}
        {normalizedFilter === "" && props.modelId !== undefined
          && !(useMultiProviderGroups
            ? props.providerGroups.some((group) => group.providerId === props.providerId && group.models.some((model) => model.id === props.modelId))
            : props.models.some((model) => model.id === props.modelId)) &&
        <div className="px-2.5 py-1.5 text-[length:var(--ui-font-meta)] text-muted-foreground break-words">当前模型：{props.modelLabel}</div>}
      </Composite>
      </CompositeProvider>
      </ScrollArea>
      </>;
    })() : <>
      <div className="agent-model-picker-effort-header">
      <ControlHint content={props.supportsFastMode
        ? <span className="control-hint-lines"><span>快速模式</span><span className="control-hint-caption">更多用量</span></span>
        : "当前模型不支持 Fast mode"} wrap>
      <span className="agent-model-picker-icon-anchor">
      <Button type="button" variant="ghost" size="icon-xs" aria-label="Fast mode" aria-pressed={props.fastMode} disabled={!props.supportsFastMode} className={cn("size-6 rounded-full text-muted-foreground hover:bg-accent hover:text-accent-foreground disabled:opacity-45", props.fastMode && "text-primary")} onClick={() => props.onFastMode(!props.fastMode)}><Zap aria-hidden="true" className="size-4" fill={props.fastMode ? "currentColor" : "none"}/></Button>
      </span>
      </ControlHint>
      <button type="button" aria-label="选择模型" ref={modelButton} className="agent-model-picker-model-link rounded-2xl px-2.5 py-1.5 text-muted-foreground transition-colors hover:bg-accent hover:text-accent-foreground" onClick={() => setView("models")}>
        <span aria-live="polite" className="agent-model-picker-effort-value text-[length:var(--ui-font-body)] text-primary">{hasEffort ? effortLabel(resolvedEffort) : "选择模型"}</span>
        <span className="agent-model-picker-model-name text-[length:var(--ui-font-caption)]">{props.modelLabel}<ChevronRight aria-hidden="true" size={14}/></span>
      </button>
      <ControlHint content="恢复默认" wrap>
      <span className="agent-model-picker-icon-anchor">
      <Button type="button" variant="ghost" size="icon-xs" aria-label="恢复默认" disabled={!props.canUseDefault || props.isDefault} className="size-6 rounded-full text-muted-foreground hover:bg-accent hover:text-accent-foreground disabled:opacity-45" onClick={props.onReset}>
        <RotateCcw aria-hidden="true" className="size-4"/>
      </Button>
      </span>
      </ControlHint>
      </div>
      {hasEffort && <div className="agent-model-picker-slider" style={{ "--effort-progress": `${progress}%`, "--effort-position": progress / 100 } as CSSProperties}>
      <div aria-hidden="true" className="agent-model-picker-slider-fill"/>
      <div aria-hidden="true" className="agent-model-picker-ticks">
        {props.efforts.map((effort) => <span key={effort} className={props.efforts.indexOf(effort) <= effortIndex ? "selected" : ""}/>)}
      </div>
      <input type="range" aria-label="选择推理强度" aria-valuetext={effortLabel(resolvedEffort)} min={0} max={Math.max(0, props.efforts.length - 1)} step={1} value={effortIndex} disabled={props.efforts.length < 2} onInput={(event) => handleEffortIndex(event.currentTarget.value)} onChange={(event) => handleEffortIndex(event.currentTarget.value)}/>
      <div aria-hidden="true" className="agent-model-picker-slider-thumb"/>
      </div>}
    </>}
    </Popover>
  </div>
  </PopoverProvider>;
}
