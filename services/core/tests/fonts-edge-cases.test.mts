import {describe, expect, it} from 'vitest';
import {CoreFontService, normalizeSvgFontFamilies, resolveBundledFont} from '../src/fonts/index.mts';

describe('Core Multi-Font Edge Cases (Regression)', () => {
  it('resolves LegacySource-*-Regular/Bold/Italic face-suffixed font names to canonical bundled families', async () => {
    expect(resolveBundledFont('LegacySource-Inconsolata-Regular')?.family).toBe('Inconsolata');
    expect(resolveBundledFont('LegacySource-lmroman10-regular')?.family).toBe('Latin Modern Roman');
    expect(resolveBundledFont('LegacySource-texgyreheros-bold')?.family).toBe('TeX Gyre Heros');

    const service = new CoreFontService();
    const svg = [
      '<svg xmlns="http://www.w3.org/2000/svg" width="320" height="80">',
      '<text x="10" y="30" font-family="LegacySource-Inconsolata-Regular">code()</text>',
      '<text x="10" y="60" font-family="ResearchAssistantSans">中文标签</text>',
      '</svg>',
    ].join('');
    const result = await service.embedSvgFonts({svg});
    expect(result.embeddedFamilies).toContain('Inconsolata');
    expect(result.embeddedFamilies).not.toContain('ResearchAssistantSans');
    expect(result.skippedFamilies).toContain('ResearchAssistantSans');
    expect(Buffer.byteLength(result.svg, 'utf8')).toBeLessThan(1_000_000);
  });

  it('handles XML entity-encoded quotes (&quot;) inside style="font-family:..." without splitting on entity semicolons', async () => {
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="300" height="100"><foreignObject width="300" height="100"><div xmlns="http://www.w3.org/1999/xhtml" style="font-family: &quot;STIX Two Math&quot;, serif; font-size: 16px;">∑αβ</div></foreignObject></svg>';

    const normalized = normalizeSvgFontFamilies(svg);
    expect(normalized).not.toContain("'&quot';");
    expect(normalized).toContain('STIX Two Math');

    const service = new CoreFontService();
    const result = await service.embedSvgFonts({svg});
    expect(result.embeddedFamilies).toContain('STIX Two Math');
    expect(result.svg).not.toContain("'&quot';");
  });
});
