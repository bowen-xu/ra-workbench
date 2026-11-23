import assert from 'node:assert/strict';
import {test} from 'node:test';
import {DoclingDocument,Table} from '../../src/engine/document.mts';

test('markdown export preserves table headers, cells and pipe escaping',()=>{
 const table=new Table(); table.rows=[['Aquifer system','Volume | km3'],['Ogallala','420'],['Guarani','380']];
 const document=new DoclingDocument('table'); document.push({kind:'table',table});
 assert.equal(document.exportToMarkdown(), '| Aquifer system      |   Volume &#124; km3 |\n|---------------------|---------------------|\n| Ogallala            |                 420 |\n| Guarani             |                 380 |\n');
});

test('markdown export keeps merged table anchors locatable',()=>{
 const table=new Table(); table.rows=[['Header',''],['Merged','Merged']]; table.structure={headerRow:[true,false],colContinuation:[[false,true],[false,true]],rowContinuation:[[false,false],[false,false]],rowHeader:[],colHeader:[]};
 const document=new DoclingDocument('merged-table'); document.push({kind:'table',table});
 assert.match(document.exportToMarkdown(), /\| Header   \|          \|\n\|----------\|----------\|/u);
 assert.match(document.exportToMarkdown(), /\| Merged   \| Merged   \|/u);
});

test('compact table export follows the original single-dash serializer',()=>{
 const table=new Table(); table.rows=[['a','b'],['1','2']];
 const document=new DoclingDocument('compact'); document.compactTables=true; document.push({kind:'table',table});
 assert.equal(document.exportToMarkdown(),'| a | b |\n| - | - |\n| 1 | 2 |\n');
});
