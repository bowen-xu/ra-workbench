import {test} from 'node:test';
import assert from 'node:assert/strict';
import {renderPaperContext} from '../../src/ai/paper-reading-provider-input.mts';
import {emptyPrepared, textItem} from '../original/ai/reading-original/input-fixture.mts';
import type {JsonOption} from '@research-assistant/workbench-backend-sdk/serde';

function render(tableJson: JsonOption): string {
  return renderPaperContext({...emptyPrepared(), contextItems: [{...textItem(), kind: 'table', tableJson}]});
}

test('reading table context uses original JSON content and exact integers without exposing option wrappers', () => {
  const text = render({some: {z: 9007199254740993n, a: [1.5, {b: '中文'}]}});
  assert.equal(text, '论文相关内容：\ntable page=1 rawRef=#/texts/0 data={"a":[1.5,{"b":"中文"}],"z":9007199254740993}\n[P1-T1]\n');
  assert.ok(!text.includes('"some"'));
});

test('reading table context distinguishes an absent value from an explicit JSON null', () => {
  assert.equal(render(null), '论文相关内容：\ntable page=1 rawRef=#/texts/0 data=\n[P1-T1]\n');
  assert.equal(render({some: null}), '论文相关内容：\ntable page=1 rawRef=#/texts/0 data=null\n[P1-T1]\n');
});
