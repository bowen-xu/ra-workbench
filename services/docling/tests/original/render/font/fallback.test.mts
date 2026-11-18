// Original render/font/fallback.rs tests, MIT. Private original helper visibility is deferred.
import assert from 'node:assert/strict'; import {test} from 'node:test'; import path from 'node:path';
import {fontDirsFrom} from '../../../../src/engine/render/font/fallback.mts';
test('system_fonts_off_keeps_only_the_deployment_directories', () => {const extra = ['/srv/fonts', '/opt/fonts'].join(path.delimiter), dirs = fontDirsFrom('.models/fonts', extra, null); assert.deepEqual(dirs, ['.models/fonts', '/srv/fonts', '/opt/fonts']);});
test('host_directories_follow_the_deployment_ones', () => {const dirs = fontDirsFrom('.models/fonts', '/srv/fonts', {home: '/home/u', windir: 'C:\\W'}); assert.deepEqual(dirs.slice(0, 3), ['.models/fonts', '/srv/fonts', '/home/u/.fonts']); assert.ok(dirs.includes('/usr/share/fonts')); assert.equal(dirs.at(-1), path.join('C:\\W', 'Fonts'));});
