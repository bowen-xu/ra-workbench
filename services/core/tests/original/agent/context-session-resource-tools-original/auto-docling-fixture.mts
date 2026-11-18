// Original auto_docling.rs pdf_tools, reusing the unique transferred Docling test parser/attachment producer.
import type {TestContext} from 'node:test';import {Parser,attachment} from '../../docling/preparation/fixture.mts';import {fixture,tools} from './fixture.mts';export {Parser,attachment};
export async function pdfTools(t:TestContext){const f=await fixture(t);await attachment(f.store,'paper','file','a'.repeat(64));const parser=new Parser();parser.install(f.store);return{...f,owner:await tools(f.store,f.id,[{kind:'paper',resourceId:'paper',attachmentId:'file',pageIndex:null}]),parser};}
