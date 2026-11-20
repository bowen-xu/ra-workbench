import assert from 'node:assert/strict';
import {test} from 'node:test';
import {SaxesParser,type EventNameToHandler,type NSOptionsWithoutNamespaces} from 'saxes';
import {parseForESLint,VisitorKeys} from 'toml-eslint-parser';

// Keep the supported plain/namespace event payloads distinct under strict checking.
const plain: NSOptionsWithoutNamespaces = {xmlns:false,additionalNamespaces:undefined,resolvePrefix:undefined};
// @ts-expect-error Namespace bindings are unavailable when xmlns is false.
const invalid: NSOptionsWithoutNamespaces = {xmlns:false,additionalNamespaces:{p:'urn:synthetic'}};
void invalid;

test('patched saxes declarations preserve plain attributes and namespace event payloads',()=>{
 let value:string|undefined;const parser=new SaxesParser(plain);
 const handler:EventNameToHandler<{xmlns:false},'opentag'>=tag=>{value=tag.attributes.label;};
 parser.on('opentag',handler);parser.write('<p label="synthetic"/>').close();assert.equal(value,'synthetic');
 let uri:string|undefined;const namespaced=new SaxesParser({xmlns:true});namespaced.on('opentag',tag=>{uri=tag.uri;});namespaced.write('<p:item xmlns:p="urn:synthetic"/>').close();assert.equal(uri,'urn:synthetic');
});
test('published TOML parser result resolves ESLint visitor key declarations without a runtime ESLint dependency',()=>{
 const result=parseForESLint('[synthetic]\nvalue=42\n');
 const keys:typeof VisitorKeys=result.visitorKeys;assert.ok(Array.isArray(keys.Program));assert.equal(result.ast.type,'Program');
});
