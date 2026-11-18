/** Exact original synthetic shell/LaTeX bytes; source-only, no execution during migration. */
export const TOOLCHAIN = "#!/bin/sh\nset -eu\nout=\nfor arg in \"$@\"; do case \"$arg\" in -outdir=*) out=${arg#-outdir=};; esac; done\ntest -n \"$out\"\nprintf '%%PDF-1.4\\nsynthetic artifact\\n%%%%EOF\\n' > \"$out/main.pdf\"\nprintf synthetic-synctex > \"$out/main.synctex.gz\"\nprintf compile-complete\n";
export const CANCEL_SCRIPT = "#!/bin/sh\nread value\nprintf should-not-reach\n";
export const MAIN = "\\documentclass{article}\n\\begin{document}\nAgent copy\n\\end{document}\n";
