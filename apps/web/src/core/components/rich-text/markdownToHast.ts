import {unified} from "unified";
import remarkParse from "remark-parse";
import remarkRehype from "remark-rehype";
import remarkGfm from "remark-gfm";
import remarkCjkFriendly from "remark-cjk-friendly";
import remarkCjkFriendlyGfmStrikethrough from "remark-cjk-friendly-gfm-strikethrough";
import type {Root} from "hast";
import {remarkLatexMath} from "./remarkLatexMath";

// Rendering and clipboard ingress share one grammar, including block-level math and CJK emphasis boundaries.
const parser = unified()
  .use(remarkParse)
  .use(remarkGfm)
  .use(remarkCjkFriendly)
  .use(remarkCjkFriendlyGfmStrikethrough)
  .use(remarkLatexMath)
  .use(remarkRehype, {allowDangerousHtml: true});
export function markdownToHast(value: string): Root {
  return parser.runSync(parser.parse(value)) as Root;
}
