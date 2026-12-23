/** @vitest-environment happy-dom */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {act} from "react";
import {createRoot} from "react-dom/client";
import {afterEach,expect,it,vi} from "vitest";
import {EditorView} from "@codemirror/view";
import {TextDiffEditor} from "./TextDiffEditor";
(globalThis as typeof globalThis & {IS_REACT_ACT_ENVIRONMENT?:boolean}).IS_REACT_ACT_ENVIRONMENT=true;
afterEach(()=>{document.body.replaceChildren();vi.restoreAllMocks();});
async function mount(){const host=document.createElement("div");document.body.append(host);const root=createRoot(host);return{host,root,close:()=>act(async()=>root.unmount())};}
it("read-only documents use the existing merge widgets and exact Undo/Keep commands",async()=>{
 const view=await mount();const review=vi.fn();
 try{
  await act(async()=>view.root.render(<TextDiffEditor content={"new text\n"} baseline={"old text\n"} onReview={review}/>));
  expect(view.host.querySelector('[contenteditable="false"]')).not.toBeNull();
  expect(view.host.querySelector('.editor-diff-chunk-actions')).not.toBeNull();
  await act(async()=>view.host.querySelector<HTMLButtonElement>('[aria-label="Keep all"]')!.click());
  expect(review).toHaveBeenLastCalledWith({content:"new text\n",baseline:"new text\n"});
  await act(async()=>view.root.render(<TextDiffEditor content={"new text\n"} baseline={"old text\n"} syncVersion={1} onReview={review}/>));
  await act(async()=>view.host.querySelector<HTMLButtonElement>('[aria-label="撤销第 1 处变更"]')!.click());
  expect(review).toHaveBeenLastCalledWith({content:"old text\n",baseline:"old text\n"});
 }finally{await view.close();}
});
it("failed save can restore canonical diff; explicit editing preserves draft callbacks",async()=>{
 const view=await mount();const review=vi.fn(),change=vi.fn();
 try{
  await act(async()=>view.root.render(<TextDiffEditor content="new" baseline="old" editable onChange={change} onReview={review}/>));
  const cm=EditorView.findFromDOM(view.host.querySelector('.cm-editor')!)!;
  await act(async()=>cm.dispatch({changes:{from:3,insert:" draft"}}));expect(change).toHaveBeenLastCalledWith("new draft");
  await act(async()=>view.root.render(<TextDiffEditor content="new" baseline="old" syncVersion={1} onReview={review}/>));
  expect(cm.state.doc.toString()).toBe("new");
  await act(async()=>view.host.querySelector<HTMLButtonElement>('[aria-label="Undo all"]')!.click());
  expect(review).toHaveBeenLastCalledWith({content:"old",baseline:"old"});
  await act(async()=>view.root.render(<TextDiffEditor content="new" baseline="old" syncVersion={2} onReview={review}/>));
  expect(cm.state.doc.toString()).toBe("new");
 }finally{await view.close();}
});
it("renders vertically centered zero-margin Undo/Keep pill buttons under EditorDiffControls.css",async()=>{
 const view=await mount();
 const style=document.createElement("style");
 style.textContent=readFileSync(resolve(__dirname,"EditorDiffControls.css"),"utf8");
 document.head.append(style);
 try{
  await act(async()=>view.root.render(<TextDiffEditor content={"new text\n"} baseline={"old text\n"} onReview={vi.fn()}/>));
  const group=view.host.querySelector<HTMLElement>(".editor-diff-chunk-actions > div");
  const undo=view.host.querySelector<HTMLButtonElement>(".editor-diff-chunk-undo");
  const keep=view.host.querySelector<HTMLButtonElement>(".editor-diff-chunk-keep");
  expect(group).not.toBeNull();
  expect(undo).not.toBeNull();
  expect(keep).not.toBeNull();
  expect(getComputedStyle(group!).alignItems).toBe("center");
  for(const button of [undo!,keep!]){
   const computed=getComputedStyle(button);
   expect(computed.display).toBe("inline-flex");
   expect(computed.alignItems).toBe("center");
   expect(computed.justifyContent).toBe("center");
   expect(computed.marginTop).toBe("0px");
   expect(computed.marginRight).toBe("0px");
   expect(computed.marginBottom).toBe("0px");
   expect(computed.marginLeft).toBe("0px");
  }
 }finally{style.remove();await view.close();}
});
it("keeps EditorDiffControls strictly single-row with progressive container compaction",async()=>{
 const view=await mount();
 const controlsCss=readFileSync(resolve(__dirname,"EditorDiffControls.css"),"utf8");
 const diffEditorCss=readFileSync(resolve(__dirname,"TextDiffEditor.css"),"utf8");
 const noteWorkspaceCss=readFileSync(resolve(__dirname,"../../features/notes/workspace/CoreNoteWorkspace.css"),"utf8");
 const style=document.createElement("style");
 style.textContent=[controlsCss,diffEditorCss].join("\n");
 document.head.append(style);
 try{
  await act(async()=>view.root.render(<TextDiffEditor content={"new text\n"} baseline={"old text\n"} onReview={vi.fn()}/>));
  const row=view.host.querySelector<HTMLElement>('.editor-diff-controls[aria-label="变更控制"]');
  expect(row).not.toBeNull();
  expect(row?.dataset.hasBulk).toBe("true");
  expect(row?.querySelector(".editor-diff-divider-nav")).not.toBeNull();
  expect(row?.querySelector(".editor-diff-divider-resolve")).not.toBeNull();
  expect(getComputedStyle(row!).flexWrap).toBe("nowrap");
  expect(controlsCss).toContain("container-type: inline-size;");
  expect(controlsCss).toContain("container-name: editor-diff-controls;");
  expect(controlsCss).toContain("@container editor-diff-controls (max-width: 344px)");
  expect(controlsCss).toContain("@container editor-diff-controls (max-width: 284px)");
  expect(controlsCss).toContain("@container editor-diff-controls (max-width: 228px)");
  expect(controlsCss).not.toMatch(/\.editor-diff-controls[^{]*\{[^}]*flex-wrap:\s*wrap/);
  expect(diffEditorCss).not.toMatch(/\.editor-diff-controls[^{]*\{[^}]*flex-wrap:\s*wrap/);
  expect(noteWorkspaceCss).not.toMatch(/\.editor-diff-control-row[^{]*\{[^}]*flex-wrap:\s*wrap/);
 }finally{style.remove();await view.close();}
});
