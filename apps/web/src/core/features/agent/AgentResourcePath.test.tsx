import {withSourceNamespaces} from "./sourceDirectoryFixtures";
/** @vitest-environment happy-dom */
import {act,type ReactNode} from "react";
import {createRoot} from "react-dom/client";
import {afterEach,expect,it,vi} from "vitest";
import {AgentResourcePath} from "./AgentResourcePath";
const directory=vi.hoisted(()=>vi.fn());
vi.mock("./sourceDirectory",()=>({sourceDirectory:directory}));
vi.mock("../../components/ControlHint",()=>({ControlHint:({children,content}:{children:ReactNode;content:ReactNode})=><>{children}<aside>{content}</aside></>}));
vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT",true);
const cleanups:(()=>Promise<void>)[]=[];
afterEach(async()=>{for(const cleanup of cleanups.splice(0))await cleanup();vi.clearAllMocks();});
async function mount(path?:string,childCategory?:string){
 const host=document.createElement("div"),root=createRoot(host);document.body.append(host);
 cleanups.push(async()=>{await act(async()=>root.unmount());host.remove();});
 await act(async()=>root.render(<AgentResourcePath path={path} childCategory={childCategory}/>));return host;
}
it("converts each project ID/path segment to a readable folder without repeating relative prefixes",async()=>{
 const projectSummary={title:"项目草稿"};
 const file={value:{kind:"projectFile",project:projectSummary,file:{relativePath:"sections/nested/main.tex"}},child:async()=>undefined};
 const nested={value:{kind:"folder",project:projectSummary,path:"sections/nested"},child:async(id:string)=>id==="main.tex"?file:undefined};
 const folder={value:{kind:"folder",project:projectSummary,path:"sections"},child:async(id:string)=>id==="nested"?nested:undefined};
 const project={value:{kind:"project",project:projectSummary},child:async(id:string)=>id==="sections"?folder:undefined};
 directory.mockReturnValue(withSourceNamespaces({value:{kind:"root"},child:async(id:string)=>id==="private-project-id"?project:undefined}));
 const host=await mount("source://writings/private-project-id/sections/nested/main.tex");
 expect(host.querySelector(".tool-read-file-name")?.textContent).toBe("所有写作项目 / 项目草稿 / sections / nested / main.tex");
 expect(host.textContent).not.toContain("private-project-id");expect(host.textContent).not.toContain("source://");
});
it("keeps the source scope and its child-note names while adding an explicit category restriction",async()=>{
 const note={value:{kind:"note",snapshot:{page:{title:"实验笔记"}}},child:async()=>undefined};
 directory.mockReturnValue(withSourceNamespaces({value:{kind:"root"},child:async(id:string)=>id==="note-id"?note:undefined}));
 const host=await mount("source://notes/note-id","笔记");
 expect(host.querySelector(".tool-read-file-name")?.textContent).toBe("所有笔记 / 实验笔记 / 笔记");
 expect(host.textContent).not.toContain("source-id");expect(host.textContent).not.toContain("note-id");
});
it.each(["所有笔记","所有文献","所有写作项目"])("renders the %s virtual category without fabricating an object ID",async category=>{
 const host=await mount(undefined,category);expect(host.querySelector(".tool-read-file-name")?.textContent).toBe(category);
 expect(directory).not.toHaveBeenCalled();
});
it("does not reveal unresolved identities or replace them with guessed names",async()=>{
 directory.mockReturnValue(withSourceNamespaces({value:{kind:"root"},child:async()=>undefined}));
 const host=await mount("source://notes/missing-private-id");
 expect(host.querySelector(".tool-read-file-name")?.textContent).toBe("所有笔记 / 来源不可用");expect(host.textContent).not.toContain("missing-private-id");
});
it("resolves all path prefixes in a single top-down walk and gates offscreen items via IntersectionObserver",async()=>{
 const projectSummary={title:"项目草稿"};
 const file={value:{kind:"projectFile",project:projectSummary,file:{relativePath:"sections/nested/main.tex"}},child:vi.fn(async()=>undefined)};
 const nested={value:{kind:"folder",project:projectSummary,path:"sections/nested"},child:vi.fn(async(id:string)=>id==="main.tex"?file:undefined)};
 const folder={value:{kind:"folder",project:projectSummary,path:"sections"},child:vi.fn(async(id:string)=>id==="nested"?nested:undefined)};
 const project={value:{kind:"project",project:projectSummary},child:vi.fn(async(id:string)=>id==="sections"?folder:undefined)};
 const rootChild=vi.fn(async(id:string)=>id==="private-project-id"?project:undefined);
 directory.mockReturnValue(withSourceNamespaces({value:{kind:"root"},child:rootChild}));

 const observers:Array<{callback:IntersectionObserverCallback;observed:Set<Element>}>=[];
 class MockIO implements IntersectionObserver{
  readonly root=null;readonly rootMargin="120px";readonly thresholds=[0];
  readonly observed=new Set<Element>();
  constructor(private readonly cb:IntersectionObserverCallback){observers.push({callback:cb,observed:this.observed});}
  observe(el:Element){this.observed.add(el);}
  unobserve(el:Element){this.observed.delete(el);}
  disconnect(){this.observed.clear();}
  takeRecords(){return [];}
 }
 vi.stubGlobal("IntersectionObserver",MockIO);
 try{
  const host=await mount("source://writings/private-project-id/sections/nested/main.tex");
  // Offscreen: 0 directory walks yet.
  expect(directory).not.toHaveBeenCalled();

  const target=host.querySelector(".tool-read-file-name")!;
  await act(async()=>{
   observers[0]!.callback([{target,isIntersecting:true,intersectionRatio:1} as IntersectionObserverEntry],{} as IntersectionObserver);
   await Promise.resolve();
  });

  expect(host.querySelector(".tool-read-file-name")?.textContent).toBe("所有写作项目 / 项目草稿 / sections / nested / main.tex");
  // Single top-down walk: sourceDirectory called once (not 5 times), each child edge walked once.
  expect(directory).toHaveBeenCalledTimes(1);
  expect(rootChild).toHaveBeenCalledTimes(1);
  expect(project.child).toHaveBeenCalledTimes(1);
  expect(folder.child).toHaveBeenCalledTimes(1);
  expect(nested.child).toHaveBeenCalledTimes(1);
 }finally{
  vi.unstubAllGlobals();
 }
});
