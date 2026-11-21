// Port of docling-pdf/src/textparse.rs encoding tables (MIT).
import {deref,nameText,type PdfDocument,type PdfDictionary} from '../pdf/object-model.mts';
const CMSY: readonly string[] = [
        '−', '·', '×', '∗', '÷', '⋄', '±', '∓', '⊕', '⊖', '⊗', '⊘', '⊙', '◯', '∘', '•', '≍', '≡',
        '⊆', '⊇', '≤', '≥', '≼', '≽', '∼', '≈', '⊂', '⊃', '≪', '≫', '≺', '≻', '←', '→', '↑', '↓',
        '↔', '↗', '↘', '≃', '⇐', '⇒', '⇑', '⇓', '⇔', '↖', '↙', '∝', '′', '∞', '∈', '∋', '△', '▽',
        '̸', '↦', '∀', '∃', '¬', '∅', 'ℜ', 'ℑ', '⊤', '⊥', 'ℵ', 'A', 'B', 'C', 'D', 'E', 'F',
        'G', 'H', 'I', 'J', 'K', 'L', 'M', 'N', 'O', 'P', 'Q', 'R', 'S', 'T', 'U', 'V', 'W', 'X',
        'Y', 'Z', '∪', '∩', '⊎', '∧', '∨', '⊢', '⊣', '⌊', '⌋', '⌈', '⌉', '{', '}', '⟨', '⟩', '|',
        '∥', '↕', '⇕', '\\', '≀', '√', '∐', '∇', '∫', '⊔', '⊓', '⊑', '⊒', '§', '†', '‡', '¶', '♣',
        '♢', '♡', '♠',];
const CMMI: readonly string[] = [
        'Γ', 'Δ', 'Θ', 'Λ', 'Ξ', 'Π', 'Σ', 'Υ', 'Φ', 'Ψ', 'Ω', 'α', 'β', 'γ', 'δ', 'ε', 'ζ', 'η',
        'θ', 'ι', 'κ', 'λ', 'μ', 'ν', 'ξ', 'π', 'ρ', 'σ', 'τ', 'υ', 'φ', 'χ', 'ψ', 'ω', 'ϵ', 'ϑ',
        'ϖ', 'ϱ', 'ς', 'ϕ', '↼', '↽', '⇀', '⇁', '↩', '↪', '▷', '◁', '0', '1', '2', '3', '4', '5',
        '6', '7', '8', '9', '.', ',', '<', '/', '>', '⋆', '∂', 'A', 'B', 'C', 'D', 'E', 'F', 'G',
        'H', 'I', 'J', 'K', 'L', 'M', 'N', 'O', 'P', 'Q', 'R', 'S', 'T', 'U', 'V', 'W', 'X', 'Y',
        'Z', '♭', '♮', '♯', '⌣', '⌢', 'ℓ', 'a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j', 'k',
        'l', 'm', 'n', 'o', 'p', 'q', 'r', 's', 't', 'u', 'v', 'w', 'x', 'y', 'z', 'ı', 'ȷ', '℘',
        '⃗', '⁀',];
const HIGH: readonly string[] = [
        'Ä', 'Å', 'Ç', 'É', 'Ñ', 'Ö', 'Ü', 'á',  // 0x80
        'à', 'â', 'ä', 'ã', 'å', 'ç', 'é', 'è',  // 0x88
        'ê', 'ë', 'í', 'ì', 'î', 'ï', 'ñ', 'ó',  // 0x90
        'ò', 'ô', 'ö', 'õ', 'ú', 'ù', 'û', 'ü',  // 0x98
        '†', '°', '¢', '£', '§', '•', '¶', 'ß',  // 0xA0
        '®', '©', '™', '´', '¨', '≠', 'Æ', 'Ø',  // 0xA8
        '∞', '±', '≤', '≥', '¥', 'µ', '∂', '∑',  // 0xB0
        '∏', 'π', '∫', 'ª', 'º', 'Ω', 'æ', 'ø',  // 0xB8
        '¿', '¡', '¬', '√', 'ƒ', '≈', '∆', '«',  // 0xC0
        '»', '…', ' ', 'À', 'Ã', 'Õ', 'Œ', 'œ',  // 0xC8
        '–', '—', '“', '”', '‘', '’', '÷', '◊',  // 0xD0
        'ÿ', 'Ÿ', '⁄', '¤', '‹', '›', 'ﬁ', 'ﬂ',  // 0xD8
        '‡', '·', '‚', '„', '‰', 'Â', 'Ê', 'Á',  // 0xE0
        'Ë', 'È', 'Í', 'Î', 'Ï', 'Ì', 'Ó', 'Ô',  // 0xE8
        '\u0000', 'Ò', 'Ú', 'Û', 'Ù', 'ı', 'ˆ', '˜',  // 0xF0
        '¯', '˘', '˙', '˚', '¸', '˝', '˛', 'ˇ',  // 0xF8
];
const GLYPHS = new Map<string,string>([
["space",' '],
["exclam",'!'],
["quotedbl",'"'],
["numbersign",'#'],
["dollar",'$'],
["percent",'%'],
["ampersand",'&'],
["quotesingle",'\''],
["parenleft",'('],
["parenright",')'],
["asterisk",'*'],
["plus",'+'],
["comma",','],
["hyphen",'-'],
["period",'.'],
["slash",'/'],
["zero",'0'],
["one",'1'],
["two",'2'],
["three",'3'],
["four",'4'],
["five",'5'],
["six",'6'],
["seven",'7'],
["eight",'8'],
["nine",'9'],
["colon",':'],
["semicolon",';'],
["less",'<'],
["equal",'='],
["greater",'>'],
["question",'?'],
["at",'@'],
["bracketleft",'['],
["backslash",'\\'],
["bracketright",']'],
["asciicircum",'^'],
["underscore",'_'],
["grave",'`'],
["braceleft",'{'],
["bar",'|'],
["braceright",'}'],
["asciitilde",'~'],
["bullet",'•'],
["periodcentered",'·'],
["endash",'–'],
["emdash",'—'],
["quoteright",'’'],
["quoteleft",'‘'],
["quotedblleft",'“'],
["quotedblright",'”'],
["quotedblbase",'„'],
["quotesinglbase",'‚'],
["ff",'ﬀ'],
["fi",'ﬁ'],
["fl",'ﬂ'],
["ffi",'ﬃ'],
["ffl",'ﬄ'],
["ft",'ﬅ'],
["st",'ﬆ'],
["degree",'°'],
["trademark",'™'],
["registered",'®'],
["copyright",'©'],
["ellipsis",'…'],
["minus",'−'],
["fraction",'⁄'],
["nbspace",' '],
["alpha",'α'],
["beta",'β'],
["gamma",'γ'],
["delta",'δ'],
["epsilon",'ε'],
["epsilon1",'ε'],
["zeta",'ζ'],
["eta",'η'],
["theta",'θ'],
["theta1",'θ'],
["iota",'ι'],
["kappa",'κ'],
["lambda",'λ'],
["mu",'μ'],
["nu",'ν'],
["xi",'ξ'],
["omicron",'ο'],
["pi",'π'],
["pi1",'π'],
["rho",'ρ'],
["rho1",'ρ'],
["sigma",'σ'],
["sigma1",'ς'],
["tau",'τ'],
["upsilon",'υ'],
["phi",'φ'],
["phi1",'φ'],
["chi",'χ'],
["psi",'ψ'],
["omega",'ω'],
["omega1",'ω'],
["Gamma",'Γ'],
["Delta",'Δ'],
["Theta",'Θ'],
["Lambda",'Λ'],
["Xi",'Ξ'],
["Pi",'Π'],
["Sigma",'Σ'],
["Upsilon",'Υ'],
["Phi",'Φ'],
["Psi",'Ψ'],
["Omega",'Ω'],
["lessequal",'≤'],
["greaterequal",'≥'],
["notequal",'≠'],
["approxequal",'≈'],
["equivalence",'≡'],
["element",'∈'],
["plusminus",'±'],
["multiply",'×'],
["divide",'÷'],
["infinity",'∞'],
["partialdiff",'∂'],
["gradient",'∇'],
["summation",'∑'],
["product",'∏'],
["integral",'∫'],
["radical",'√'],
["proportional",'∝'],
["arrowright",'→'],
["arrowleft",'←'],
["arrowup",'↑'],
["arrowdown",'↓'],
["arrowboth",'↔'],
["arrowdblright",'⇒'],
["logicaland",'∧'],
["logicalor",'∨'],
["intersection",'∩'],
["union",'∪'],
["similar",'∼'],
["congruent",'≅'],
["dotmath",'⋅'],
["asteriskmath",'∗'],
]);
const decode=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true});
export function glyphNameToChar(name:Uint8Array|string):string|null {
 let s:string;try{s=typeof name==='string'?name:decode.decode(name);}catch{return null;}
 if(s.startsWith('uni')){const h=s.slice(3,7);if(h.length===4&&/^[0-9a-f]+$/i.test(h)){const cp=parseInt(h,16);return cp>=0xd800&&cp<=0xdfff?null:String.fromCodePoint(cp);}}
 if(/^[A-Za-z]$/.test(s))return s;
 const resolved=GLYPHS.get(s);if(resolved!==undefined)return resolved;
 const i=s.indexOf('.');return i>0?glyphNameToChar(s.slice(0,i)):null;
}
export function baseFontName(fdict:PdfDictionary):Uint8Array|null {
 const obj=fdict.get('BaseFont');if(obj?.kind!=='name')return null;
 return obj.value[6]===43?obj.value.slice(7):obj.value.slice();
}
export function winansiTable():Map<number,string>{
 const m=new Map<number,string>();for(let b=32;b<=126;b++)m.set(b,String.fromCodePoint(b));
 for(const[b,c]of [[0x91,'‘'],[0x92,'’'],[0x93,'“'],[0x94,'”'],[0x95,'•'],[0x96,'–'],[0x97,'—'],[0x85,'…'],[0xa0,' ']]as const)m.set(b,c);
 for(let b=0xa1;b<=0xff;b++)if(!m.has(b))m.set(b,String.fromCodePoint(b));return m;
}
export function macromanTable():Map<number,string>{const m=new Map<number,string>();for(let b=32;b<=126;b++)m.set(b,String.fromCodePoint(b));for(let b=0x80;b<=0xff;b++){const c=HIGH[b-0x80]!;if(c!=='\0')m.set(b,c);}return m;}
export function texMathBuiltin(fdict:PdfDictionary):Map<number,string>|null{
 const name=baseFontName(fdict);if(!name)return null;let s:string;try{s=decode.decode(name).replace(/[a-z]/g,c=>c.toUpperCase());}catch{return null;}
 const table=s.startsWith('CMSY')||s.startsWith('CMBSY')?CMSY:s.startsWith('CMMI')?CMMI:null;
 return table?new Map(table.map((c,i)=>[i,c])):null;
}
export function simpleEncodingTable(doc:PdfDocument,fdict:PdfDictionary):Map<number,string>{
 const enc=deref(doc,fdict.get('Encoding'));
 const base=enc?.kind==='name'?nameText(enc):enc?.kind==='dictionary'?nameText(enc.value.get('BaseEncoding')):'';
 const m=base==='MacRomanEncoding'?macromanTable():!base?(texMathBuiltin(fdict)??winansiTable()):winansiTable();
 const diffs=enc?.kind==='dictionary'?deref(doc,enc.value.get('Differences')):null;
 if(diffs?.kind==='array'){let code=0;for(const el of diffs.value){if(el.kind==='integer')code=Number(BigInt.asUintN(8,el.value));else if(el.kind==='name'){const ch=glyphNameToChar(el.value);if(ch!==null)m.set(code,ch);code=(code+1)&255;}}}return m;
}
