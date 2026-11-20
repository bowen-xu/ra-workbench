import {record} from '../model-contracts-original/fixture.mts';
import {must} from '../model-contracts-original/fixture.mts';
// Original shell_tools/output.rs one complete inline omission / UTF-8 split regression.
import test from 'node:test';import assert from 'node:assert/strict';import {stream} from '../../../../src/agent/shell-tools/output.mts';
test('joins_contiguous_utf8_but_preserves_real_omissions_and_invalid_bytes',()=>{const bytes=Buffer.from('中文'),output={head:bytes.subarray(0,2),tail:bytes.subarray(2),omittedBytes:0n};assert.equal(record(must(stream(output))).head,'中文');assert.equal(record(must(stream(output))).lossyUtf8,false);const omitted={...output,omittedBytes:8n};assert.equal(record(must(stream(omitted))).omittedBytes,8n);assert.equal(record(must(stream(omitted))).lossyUtf8,true);});
