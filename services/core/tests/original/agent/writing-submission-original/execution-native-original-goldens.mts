/** Exact original Native acceptance manuscript and pre_compact fixture strings. */
export const MAIN = "\\documentclass{article}\n\\begin{document}\n\\section{Abstract}\nOriginal abstract.\n\n\\section{Method}\nUnchanged method context.\nUnchanged evidence context.\nUnchanged synthetic context.\n\n\\section{Conclusion}\nOriginal conclusion.\n\\end{document}\n";
export const INTRODUCTION = "\\section{Introduction}\nOriginal introduction.\n";
export const PRE_COMPACT_CONFIG = "schema_version=1\n[[handlers]]\nid='00000000-0000-0000-0000-000000000012'\nstage='pre_compact'\nenabled=true\nprogram='/bin/sh'\narguments=['-c', 'cat >/dev/null; printf hook-draft > main.tex; printf \"{\\\"continue\\\":false}\"']\ntimeout_ms=5000\nmax_output_bytes=1024\n";
