import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { validateModelRequest, type ModelMessage } from '@research-assistant/agent-core/model';
import {
  EPHEMERAL_VISUAL_MARKER,
  hydrateTrailingTmpImages,
  materializePluginEphemeralImages,
  parseTmpSourceUrl,
  readTmpImage,
} from '../src/agent/tmp-files.mts';

const ONE_PIXEL_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const SAMPLE_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" width="160" height="80" viewBox="0 0 160 80"><rect width="160" height="80" fill="#eef4fa"/><text x="80" y="45" text-anchor="middle" font-size="14">Preview</text></svg>';

describe('Core source://tmp ephemeral visual store', () => {
  const createdDirs: string[] = [];

  afterEach(async () => {
    for (const dir of createdDirs.splice(0)) {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('strips _ephemeralImages before DB storage, writes PNG/SVG->PNG to source://tmp, and rejects unsafe paths', async () => {
    const tmpDir = await mkdtemp(path.join(os.tmpdir(), 'ra-agent-tmp-test-'));
    createdDirs.push(tmpDir);

    const materialized = (await materializePluginEphemeralImages(tmpDir, {
      id: 'item-1',
      _ephemeralImages: [
        {
          mediaType: 'image/png',
          base64: ONE_PIXEL_PNG_BASE64,
          nameHint: 'Ref Original',
          label: 'Reference preview',
        },
        {
          mediaType: 'image/svg+xml',
          base64: Buffer.from(SAMPLE_SVG, 'utf8').toString('base64'),
          nameHint: 'Rendered Output',
          label: 'Rendered preview',
          maxWidth: 640,
        },
      ],
    })) as Record<string, unknown>;

    expect(materialized._ephemeralImages).toBeUndefined();
    expect(materialized.id).toBe('item-1');
    const metas = materialized.ephemeralImages as Array<{ path: string; mediaType: string; byteSize: bigint; label?: string }>;
    expect(Array.isArray(metas)).toBe(true);
    expect(metas.length).toBeGreaterThanOrEqual(1);
    expect(metas[0]!.path).toMatch(/^source:\/\/tmp\/ref-original-[0-9a-f]{12}\.png$/u);
    expect(metas[0]!.mediaType).toBe('image/png');
    expect(metas[0]!.label).toBe('Reference preview');

    const loaded = await readTmpImage(tmpDir, metas[0]!.path);
    expect(loaded).not.toBeNull();
    expect(loaded!.bytes.byteLength).toBeGreaterThan(0);

    // Path traversal & non-tmp namespaces must be rejected.
    expect(parseTmpSourceUrl('source://tmp/../secret.png')).toBeNull();
    expect(parseTmpSourceUrl('source://notes/abc.png')).toBeNull();
    expect(parseTmpSourceUrl('source://tmp/foo/bar.png')).toBeNull();
    expect(parseTmpSourceUrl('source://tmp/script.svg')).toBeNull();
    expect(await readTmpImage(tmpDir, 'source://tmp/../secret.png')).toBeNull();
  });

  it('hydrates trailing toolResult source://tmp images plus earlier reference image into a valid ModelRequest', async () => {
    const tmpDir = await mkdtemp(path.join(os.tmpdir(), 'ra-agent-tmp-hydrate-'));
    createdDirs.push(tmpDir);

    const first = (await materializePluginEphemeralImages(tmpDir, {
      _ephemeralImages: [{ mediaType: 'image/png', base64: ONE_PIXEL_PNG_BASE64, nameHint: 'orig' }],
    })) as { ephemeralImages: Array<{ path: string }> };
    const second = (await materializePluginEphemeralImages(tmpDir, {
      _ephemeralImages: [
        {
          mediaType: 'image/svg+xml',
          base64: Buffer.from(SAMPLE_SVG, 'utf8').toString('base64'),
          nameHint: 'adapted',
        },
      ],
    })) as { ephemeralImages: Array<{ path: string }> };

    const origUrl = first.ephemeralImages[0]!.path;
    const adaptedUrl = second.ephemeralImages?.[0]?.path ?? origUrl;

    const messages: ModelMessage[] = [
      { kind: 'system', text: 'System' },
      { kind: 'user', content: [{ kind: 'text', text: 'Draw a figure' }], sourceItemId: null },
      {
        kind: 'assistant',
        content: [],
        toolCalls: [{ callId: 'c1', name: 'tool_inspect', namespace: null, arguments: {}, rawArgumentsJson: '{}' }],
        phase: null,
      },
      { kind: 'toolResult', callId: 'c1', content: JSON.stringify({ ephemeralImages: [{ path: origUrl }] }), isError: false },
      // Simulate stale ephemeral visual message from prior step that must be stripped.
      { kind: 'user', content: [{ kind: 'text', text: `${EPHEMERAL_VISUAL_MARKER}\nstale` }], sourceItemId: null },
      {
        kind: 'assistant',
        content: [],
        toolCalls: [{ callId: 'c2', name: 'tool_preview', namespace: null, arguments: {}, rawArgumentsJson: '{}' }],
        phase: null,
      },
      { kind: 'toolResult', callId: 'c2', content: JSON.stringify({ ephemeralImages: [{ path: adaptedUrl }] }), isError: false },
    ];

    const hydrated = await hydrateTrailingTmpImages(tmpDir, messages);
    // Stale marker removed, one fresh trailing visual inspection message appended.
    const visualMsgs = hydrated.filter(
      m => m.kind === 'user' && m.content[0]?.kind === 'text' && m.content[0].text.startsWith(EPHEMERAL_VISUAL_MARKER),
    );
    expect(visualMsgs).toHaveLength(1);
    const visualMsg = visualMsgs[0]!;
    if (visualMsg.kind !== 'user') throw new Error('expected user message');
    const imageParts = visualMsg.content.filter(part => part.kind === 'image');
    expect(imageParts.length).toBe(adaptedUrl === origUrl ? 1 : 2);

    // Must pass strict ModelRequest validation for vision-capable models.
    expect(() =>
      validateModelRequest(
        {
          requestId: 'req-1',
          model: { providerId: 'openai', modelId: 'gpt-5', revision: '1' },
          messages: hydrated,
          tools: [],
          maxOutputTokens: 1024,
          parallelToolCalls: false,
          reasoningEffort: null,
          capturedHistory: null,
        },
        { vision: true, tools: true, parallelTools: true, reasoningEfforts: [] },
      ),
    ).not.toThrow();
  });
});
