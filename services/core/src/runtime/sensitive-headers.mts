import {inspect} from 'node:util';

const marked = new WeakMap<Headers, Set<string>>();

/** Native HeaderValue sensitivity at the Node boundary. Wire values stay exact;
 * ordinary Headers/Request inspection hides only the explicitly marked names. */
export function setSensitiveHeader(headers:Headers,name:string,value:string):void {
  let names=marked.get(headers);
  if(names===undefined){
    names=new Set<string>();
    const sensitive=names;
    Object.defineProperty(headers,inspect.custom,{value:()=>Object.fromEntries(
      [...headers].map(([key,item])=>[key,sensitive.has(key)?'[Sensitive]':item]),
    )});
    marked.set(headers,names);
  }
  headers.set(name,value);
  names.add(name.toLowerCase());
}

export function isSensitiveHeader(headers:Headers,name:string):boolean {
  return headers.has(name)&&marked.get(headers)?.has(name.toLowerCase())===true;
}
