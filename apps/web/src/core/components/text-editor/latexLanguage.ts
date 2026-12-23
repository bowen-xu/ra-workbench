import { StreamLanguage, type Language } from "@codemirror/language";
import { stex } from "@codemirror/legacy-modes/mode/stex";

export function latexLanguage(): Language {
  return StreamLanguage.define(stex);
}
