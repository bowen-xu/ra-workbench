import assert from 'node:assert/strict';
import {test} from 'node:test';
import {trayStatusLabel} from './tray-helper-protocol.mts';

test('tray status labels preserve the daemon lifecycle states', () => {
  assert.equal(trayStatusLabel({state: 'starting', activeRequestCount: 0}), '状态：正在启动／加载模型');
  assert.equal(trayStatusLabel({state: 'ready', activeRequestCount: 0}), '状态：运行中，等待解析');
  assert.equal(trayStatusLabel({state: 'ready', activeRequestCount: 2}), '状态：正在解析（2 个任务）');
  assert.equal(trayStatusLabel({state: 'draining', activeRequestCount: 2}), '状态：正在退出，等待当前处理结束');
});
