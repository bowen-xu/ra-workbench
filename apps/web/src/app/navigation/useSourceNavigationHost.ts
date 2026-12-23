import { getStructuredResourceGateway } from "../../core/services/structuredResourceGateway";
import type {WorkbenchComposition} from "../workbenchComposition";
import type {SourceRole} from "../runtime/plugins/sourceWorkspaceContribution";
import { createElement, useEffect, useRef, useState } from "react";
import { formatSourceLink, resolveSourcePath } from "@research-assistant/core/source";
import { notePageId, type NoteLinkTarget, type NotePageId } from "@research-assistant/core/notes";
import { getAssetDirectoryGateway, getSourceCatalogGateway, getProjectSourceDirectory, projectSourceProviderId, type ProjectSourceAccessWithNavigation } from "../../core/services/sourceDomainGateways";
import { getNotesGateway } from "../../core/features/notes/gateways/index";
import type {ProjectSourceFile} from "@research-assistant/workbench-sdk/domain-capabilities";
import {openTextDocument} from "../../core/components/text-editor/textDocumentEvents";
import {revealTextDocumentSource, whenTextDocumentClaimed} from "../../core/components/text-editor/textDocumentSources";
import type { ReaderSourceNavigation } from "../../core/contracts/sourceNavigation";
import { sourceDirectory } from "../../core/features/agent/sourceDirectory";
import { SOURCE_NAVIGATION_EVENT, type SourceNavigationRequest, type SourceNavigationLocation } from "../../core/features/agent/sourceNavigation";
import {systemDocumentGateway} from "../../core/services/systemDocumentGateway";
import {openResolvedSystemDocument} from "../../core/features/system-documents/openSystemDocument";
import type {SourceObject} from "../../core/features/agent/sourceDirectory";
import type {WorkspaceView} from "../../core/useWorkspaceNavigation";

/** The project objects of the directory, told apart without naming any plugin's kind. */
type ProjectSourceObject = SourceObject & {readonly access?: ProjectSourceAccessWithNavigation; readonly file?: ProjectSourceFile};
const ownsTextFiles = (object: ProjectSourceObject): boolean => object.access?.readTextFile !== undefined;
const isNoteFilePath = (path: string | undefined): boolean => path?.toLowerCase().endsWith(".ranote") === true;

import type {PluginSourceActionsContribution} from "@research-assistant/workbench-sdk/activation";

import type { WorkspaceSourceNavigation, NoteSourceNavigation } from "../../core/contracts/sourceNavigation";
export type { WorkspaceSourceNavigation, NoteSourceNavigation } from "../../core/contracts/sourceNavigation";
interface Options {
  readonly composition: WorkbenchComposition;
  /** Actual selected/activated owner identity, not an arbitrary route string. */
  readonly domainProvider?: (role: SourceRole) => {readonly id: WorkspaceView} | undefined;
  readonly sourceActions?: PluginSourceActionsContribution;
  readonly chooseView: (view: WorkspaceView, destination?: string, ready?: () => void, presentation?: "workspace" | "document", cancelled?: () => void) => boolean;
  readonly research: (target: NoteLinkTarget) => void;
  readonly pdf: (source: ReaderSourceNavigation) => void;
  readonly note: (id: NotePageId) => void;
  /** The workspace of the plugin that owns a project; undefined leaves the current workspace. */
  readonly projectWorkspace?: (pluginId: string) => WorkspaceView | undefined;
  /** Lazily activates plugins declaring `onCapability:<id>` before resolving capability-backed source namespaces. */
  readonly ensureCapabilityActivated?: (capabilityId: string) => Promise<void>;
}
export function useSourceNavigationHost(options: Options) {
  const current = useRef(options); current.current = options;
  const invalidateOwner = useRef<() => void>(() => undefined);
  const [template,setTemplate]=useState<{readonly resourceId: string;
    readonly component: NonNullable<PluginSourceActionsContribution["TemplateDialog"]>} | null>(null);
  const [writing, setWriting] = useState<WorkspaceSourceNavigation>();
  const [note, setNote] = useState<NoteSourceNavigation>();
  useEffect(() => {
    let sequence = 0, active = true;
    let pending: SourceNavigationRequest | undefined;
    const listener = (event: Event) => {
      const incoming = (event as CustomEvent<SourceNavigationRequest>).detail;
      event.preventDefault();
      pending?.reject(new Error("来源导航已被新请求取代"));
      const request: SourceNavigationRequest = {...incoming,
        resolve: location => {if (pending === request) pending = undefined; incoming.resolve(location);},
        reject: reason => {if (pending === request) pending = undefined; incoming.reject(reason);}};
      pending = request;
      setWriting(undefined);
      const token = ++sequence;
       let owner: {readonly role: SourceRole; readonly provider: {readonly id: WorkspaceView}} | undefined;
       const provider = (role: SourceRole) => current.current.domainProvider
         ? current.current.domainProvider(role) : undefined;
       const unavailable = (role: string) => new Error(`plugin_unavailable：${role} 未装配；来源与原资源已保留。`);
      const assertCurrent = () => {
        if (!active || token !== sequence) throw new Error("来源导航已被新请求取代");
         if (owner && provider(owner.role) !== owner.provider) throw unavailable(owner.role);
      };
       const requireOwner = (role: SourceRole) => {
         const selected = provider(role);
         if (!selected) throw unavailable(role);
         owner = {role, provider: selected};
        assertCurrent();
      };
      const readerView = (): WorkspaceView => {
        if (!owner || owner.role !== "reader") requireOwner("reader");
        assertCurrent();
        if (!owner) throw unavailable("reader");
        return owner.provider.id;
      };
      // This is the original single pending request, not a replay queue. Owner
      // withdrawal must finish it even if its editor never acknowledges it.
      invalidateOwner.current = () => {
         if (pending !== request || !owner || provider(owner.role) === owner.provider) return;
        sequence++;
         request.reject(unavailable(owner.role));
        setWriting(value => value?.token === token ? undefined : value);
        setNote(value => value?.token === token ? undefined : value);
      };
      void (async () => {
        const writing = request.link.path[0] === "writings";
        const role = request.link.path[0] === "library" ? "reader" : undefined;
        if (role) requireOwner(role);
        if (request.link.path[0] === "assets") {
          await current.current.ensureCapabilityActivated?.("note.embeds");
          assertCurrent();
        }
        const notes = getNotesGateway();
        const root = sourceDirectory({
          catalog: getSourceCatalogGateway(),
          notes,
          projects: getProjectSourceDirectory(),
          assets: getAssetDirectoryGateway(),
          structured: getStructuredResourceGateway(),
          documents: systemDocumentGateway,
        });
        const object = (await resolveSourcePath(root, request.link)).value;
        assertCurrent();
        // A project whose provider offers its text files opens in the shared text editor.
        // Every other writing object needs the writing editor's owner.
        const textProject = ownsTextFiles(object as ProjectSourceObject);
        if (writing && !textProject) requireOwner("editor");
        const locator = request.link.locator;
        async function visitWorkspace(view: WorkspaceView, destination?: string): Promise<void> {
          await new Promise<void>((resolve, reject) => {
            const cancelled = () => reject(new Error("当前编辑状态尚未保存，无法打开来源"));
            if (!current.current.chooseView(view, destination, resolve, request.options?.presentation, cancelled)) cancelled();
          });
          assertCurrent();
        }
        // A plugin-owned text project: the shared text editor shows the file and the
        // provider remains its only reader and writer. An open tab is reused first.
        async function openTextProject(object: ProjectSourceObject,
          request: SourceNavigationRequest, located: (location?: SourceNavigationLocation) => void): Promise<void> {
          const workspace = current.current.projectWorkspace?.(projectSourceProviderId(object.access!) ?? "");
          if (object.file === undefined) {
            if (workspace) await visitWorkspace(workspace);
            request.resolve(); return;
          }
          // The link names the project; its provider supplies the title.
          const projectId = request.link.path[1];
          if (projectId === undefined) throw new Error("找不到文件对象");
          const openResource = object.access?.openResource;
          if (request.link.locator === undefined && request.options?.presentation !== "document" && typeof openResource === "function") {
            if (workspace) await visitWorkspace(workspace);
            const handled = await openResource({projectId, relativePath: object.file.relativePath});
            assertCurrent();
            if (handled === true) { request.resolve(); return; }
          }
          const source = formatSourceLink({path: request.link.path});
          const focus = {source, ...(request.link.locator ? {locator: request.link.locator} : {}),
            ...(request.options?.locate ? {locate: true} : {}), resolve: located, reject: request.reject};
          if (revealTextDocumentSource(focus)) return;
          const file = {projectId, relativePath: object.file.relativePath};
          const read = object.access!.readTextFile!, write = object.access!.writeTextFile;
          const content = await read(file);
          assertCurrent();
          // The tab guards against the file it loaded, not against the editor's review baseline.
          let loaded = content.sha256;
          const opened = openTextDocument({id: source, source, path: object.file.relativePath,
            title: `${(await object.access!.listProjects()).find((project) => project.id === projectId)?.title ?? projectId} · ${object.file.relativePath.split("/").at(-1) ?? object.file.relativePath}`,
            ...(workspace ? {owner: workspace} : {}), content: content.content,
            ...(write ? {save: async (text: string) => {
              loaded = (await write({...file, content: text, expectedSha256: loaded})).sha256;
            }} : {readOnly: true})});
          if (!opened) throw new Error("当前编辑状态尚未保存，无法打开来源");
          // The tab claims its address once its workspace has finished switching.
          await whenTextDocumentClaimed(source, 10_000);
          assertCurrent();
          if (!request.link.locator && !request.options?.locate) { request.resolve(); return; }
          if (!revealTextDocumentSource(focus)) throw new Error("来源文本未能打开");
        }
        if (object.kind === "systemDocument") {
          if (locator) throw new Error("内置文档不支持此定位符");
          openResolvedSystemDocument(object.document, systemDocumentGateway, () => active && token === sequence);
          if (active && token === sequence) request.resolve();
          return;
        }
        if (object.kind === "asset") {
          if (locator) throw new Error("该资产对象不支持此定位符");
          await object.asset.open();
          assertCurrent();
          request.resolve();
          return;
        }
        if (object.kind === "directory" || object.kind === "root") {
          const view = request.link.path[0] === "library" ? readerView() : request.link.path[0] === "notes" ? "notes" : request.link.path[0] === "writings" ? "writing" : undefined;
          if (view) await visitWorkspace(view);
          request.resolve(); return;
        }
        const located = (location?: SourceNavigationLocation) => {
          try {assertCurrent(); request.resolve(location);} catch (reason) {request.reject(reason);}
        };
        async function openNote(id: string) {
          if (locator && locator.kind !== "block") throw new Error("笔记定位需要 block 定位符");
          if (locator?.kind === "block") {
            const snapshot = await notes.loadDocument(notePageId(id));
            const contains = (blocks: typeof snapshot.document.blocks): boolean => blocks.some(block => block.id === locator.blockId || contains(block.children));
            if (!contains(snapshot.document.blocks)) throw new Error("来源笔记块不存在或已被删除");
          }
          assertCurrent();
          await visitWorkspace("notes", id);
          setNote(locator?.kind === "block" ? { pageId: id, blockId: locator.blockId, token, ...(locator.range ? { range: locator.range } : {}), ...(request.options?.locate ? {onLocated: located, onError: request.reject} : {}) } : undefined);
          current.current.note(notePageId(id));
        }
        if(object.kind === "structuredCatalog" || object.kind === "structuredObject" && object.resource.kind === "readingTemplate") {
          if(locator) throw new Error("模板资源不支持此定位符");
           requireOwner("reader");
          const TemplateDialog = current.current.sourceActions?.TemplateDialog;
          if (!TemplateDialog) throw new Error("plugin_unavailable：阅读模板界面需要文献管理插件；原资源已保留。");
          setTemplate({resourceId: object.kind === "structuredObject" ? object.resource.id : "",
            component: TemplateDialog});
        } else if(object.kind === "structuredObject") {
          if(locator) throw new Error("结构化资源不支持此定位符");
          const ownerId=object.resource.ownerId;if(!ownerId)throw new Error("资源缺少所属对象");
           requireOwner("reader");
          await visitWorkspace(readerView());
          const item=await getSourceCatalogGateway().get(ownerId);
          assertCurrent();
          current.current.research({kind:"source",id:ownerId,labelSnapshot:item.title});
          if(object.resource.kind === "portrait") current.current.sourceActions?.openDetail?.(ownerId);
          window.setTimeout(()=>{
             if (active && token === sequence && owner && provider(owner.role) === owner.provider)
              document.querySelector<HTMLElement>(`[data-structured-resource="${object.resource.id}"]`)?.scrollIntoView({block:"nearest"});
          },0);
        } else if (object.kind === "note") { await openNote(object.snapshot.page.id); if (request.options?.locate && locator?.kind === "block") return; }
        else if (object.kind === "highlight" && locator?.kind === "block") {
          if (!object.note.pageId) throw new Error("高亮没有关联的笔记文档");
          await openNote(object.note.pageId);
          if (request.options?.locate) return;
        } else if (object.kind === "pdf" || object.kind === "highlight") {
          if (locator && locator.kind !== "line") throw new Error("PDF 定位需要带实际页码的 line 定位符");
          if (locator?.kind === "line" && locator.pageNumber === undefined) throw new Error("PDF 行列定位缺少实际页码（从 1 开始）");
          const requestedPdfPage = object.kind === "pdf" && !locator ? request.options?.pdfPage : undefined;
          if (requestedPdfPage !== undefined && (!Number.isInteger(requestedPdfPage) || requestedPdfPage < 1)) {
            throw new Error("PDF 页码必须是大于等于 1 的整数");
          }
          const trimmedQuote = object.kind === "pdf" && !locator ? (request.options?.quote?.trim() || "") : "";
          await visitWorkspace(readerView());
          const source: ReaderSourceNavigation = object.kind === "highlight" ? object.note.source : {
            sourceId: object.item.id,
            sourceTitle: object.item.title,
            attachmentId: object.attachment.id,
            contentSha256: object.attachment.contentSha256,
            pageIndex: locator?.kind === "line"
              ? locator.pageNumber! - 1
              : requestedPdfPage !== undefined
                ? requestedPdfPage - 1
                : 0,
            rects: [],
            quoteExact: trimmedQuote,
            quotePrefix: "",
            quoteSuffix: "",
            state: requestedPdfPage !== undefined && trimmedQuote.length > 0 ? "exact" : "page_only",
            ...(requestedPdfPage === undefined && trimmedQuote.length > 0 ? { searchAcrossDocument: true } : {}),
          };
          // Geometry-only PDF annotations retain their page/region in captured metadata.
          let region: {pageIndex: number; rects: typeof source.rects} | undefined;
          if (!locator && request.options?.annotation) {
            try {
              const data = JSON.parse(request.options.annotation.text) as {pageNumber?: number; rect?: Record<string, unknown>};
              const rect = data.rect;
              if (Number.isInteger(data.pageNumber) && data.pageNumber! > 0 && rect && ["x","y","width","height"].every(key => typeof rect[key] === "number" && Number.isFinite(rect[key]) && (rect[key] as number) >= 0 && (rect[key] as number) <= 1)
                && (rect.width as number) > 0 && (rect.height as number) > 0 && (rect.x as number) + (rect.width as number) <= 1 && (rect.y as number) + (rect.height as number) <= 1)
                region = {pageIndex: data.pageNumber! - 1, rects: [rect as unknown as typeof source.rects[number]]};
            } catch { /* Ordinary text annotations have no geometry envelope. */ }
          }
          current.current.pdf({ ...source, ...(region ?? {}), ...(locator?.kind === "line" ? { pageIndex: locator.pageNumber! - 1, navigationLineRange: locator.range } : {}),
            ...(request.options?.locate ? {navigationOnLocated: located, navigationOnError: request.reject} : {}) });
          if (request.options?.locate) return;
        } else {
          const project = object.kind === "project" || object.kind === "folder" || object.kind === "projectFile";
          if (locator && object.kind !== "projectFile") throw new Error("该虚拟目录没有可定位的正文");
          if (object.kind === "projectFile" && locator) {
            if (isNoteFilePath(object.file.relativePath)) {
              if (locator.kind !== "block") throw new Error("笔记定位需要 block 定位符");
            } else if (locator.kind === "block" || locator.pageNumber !== undefined) throw new Error("文本文件需要不带页码的 line 定位符");
          }
          if (object.kind === "projectFile" && locator && object.file.kind === "image") throw new Error("图片文件不支持正文行列定位");
          if (object.kind === "projectFile" && object.file.kind === "image" && request.options?.locate) throw new Error("当前写作图片没有可显示的批注编辑位置");
          if (textProject) { await openTextProject(object as ProjectSourceObject, request, located); return; }
          await visitWorkspace(project ? "writing" : readerView());
          if (object.kind === "sourceItem") current.current.research({ kind: "source", id: object.item.id, labelSnapshot: object.item.title });
          else if (project) {
            current.current.research({ kind: "project", id: object.project.id, labelSnapshot: object.project.title });
            if (object.kind === "projectFile") {
              setWriting({ resourceId: object.project.id, path: object.file.relativePath, ...(locator ? { locator } : {}), ...(request.options?.locate ? {locate:true} : {}), token, resolve: located, reject: request.reject });
              return;
            }
          } else throw new Error("无法打开来源对象");
        }
        request.resolve();
      })().catch(request.reject);
    };
    window.addEventListener(SOURCE_NAVIGATION_EVENT, listener);
    return () => { active = false; sequence++; pending?.reject(new Error("来源导航界面已关闭")); window.removeEventListener(SOURCE_NAVIGATION_EVENT, listener); };
  }, []);
  useEffect(() => {invalidateOwner.current();});
  const TemplateDialog = options.sourceActions?.TemplateDialog;
  useEffect(() => {if (template && template.component !== TemplateDialog) setTemplate(null);}, [template, TemplateDialog]);
  return { writing, note, resourceDialog:!template || template.component !== TemplateDialog ? null
    : createElement(template.component,{...(template.resourceId ? {initialResourceId:template.resourceId} : {}),onClose:()=>setTemplate(null)}) };
}
