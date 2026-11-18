// Original tesseract.rs lang_arg/bcp47_stem, MIT (fixed vendor c54f796).
import {BCP47_STEMS} from './stems.mts';
function bcp47Stem(primary: string, subtags: string[]): string | null {
  const has = (tag: string): boolean => subtags.includes(tag);
  switch (primary) {
    case 'zh': case 'ch': return ['hant', 'tw', 'hk', 'mo', 'tra'].some(has) ? 'chi_tra' : 'chi_sim';
    case 'sr': return has('latn') ? 'srp_latn' : 'srp';
    case 'az': return has('cyrl') ? 'aze_cyrl' : 'aze';
    case 'uz': return has('cyrl') ? 'uzb_cyrl' : 'uzb';
    case 'de': return has('latf') ? 'deu_latf' : 'deu';
    default: return BCP47_STEMS.get(primary) ?? null;
  }
}
export function langArg(raw: string): string {
  const stems: string[] = [];
  for (const input of raw.split('+')) {
    let part = input.trim();
    if (part.startsWith('iso:') || part.startsWith('ISO:')) part = part.slice(4).trim();
    if (!part) throw new Error(`ocr_lang ${JSON.stringify(raw)} has an empty language entry`);
    const [primary = '', ...subtags] = part.split(/[-_]/u);
    let stem: string;
    if (/^[A-Za-z]{2}$/u.test(primary)) {
      const mapped = bcp47Stem(primary.toLowerCase(), subtags.map(tag => tag.replace(/[A-Z]/g, c => c.toLowerCase())));
      if (mapped === null) throw new Error(`ocr_lang ${JSON.stringify(part)}: no Tesseract traineddata name is known for that BCP-47 tag; give the tessdata stem directly (e.g. \`deu\`, \`chi_sim\`, \`script/Latin\` — see \`tesseract --list-langs\`)`);
      stem = mapped;
    } else {
      const lower = part.replace(/[A-Z]/g, c => c.toLowerCase());
      const aliases = new Map([['english', 'eng'], ['chinese', 'chi_sim'], ['chinese_cht', 'chi_tra']]);
      const alias = aliases.get(lower);
      if (alias !== undefined) stem = alias;
      else {
        if (!/^[A-Za-z0-9_/][A-Za-z0-9_/-]*$/u.test(part)) throw new Error(`ocr_lang ${JSON.stringify(part)} is not a Tesseract language identifier (letters, digits, \`_\`, \`/\`, \`-\`; e.g. \`eng\`, \`deu+fra\`, \`script/Cyrillic\`)`);
        stem = part;
      }
    }
    if (!stems.includes(stem)) stems.push(stem);
  }
  return stems.join('+');
}
