import { fromMarkdown } from "mdast-util-from-markdown";
import { mathFromMarkdown } from "mdast-util-math";
import { math } from "micromark-extension-math";
import { describe, expect, it } from "vitest";

import { singleDollarMathExtension } from "../../src/client/markdown-math";

function extractInlineMath(markdown: string): string[] {
  const tree = fromMarkdown(markdown, {
    extensions: [math({ singleDollarTextMath: false }), singleDollarMathExtension],
    mdastExtensions: [mathFromMarkdown()],
  });
  const values: string[] = [];
  function visit(node: (typeof tree.children)[number]): void {
    if (node.type === "inlineMath") values.push(node.value);
    if ("children" in node) node.children.forEach(visit);
  }
  tree.children.forEach(visit);
  return values;
}

describe("singleDollarMathExtension", () => {
  it("parses Pandoc-style single-dollar inline math and rejects currency or invalid boundaries", () => {
    const cases = [
      { name: "standard inline math", input: "Inline $E = mc^2$.", expected: ["E = mc^2"] },
      {
        name: "leading digit math formula",
        input: "ROAS = $1.15 / 0.86 \\approx \\mathbf{134\\%}$。",
        expected: ["1.15 / 0.86 \\approx \\mathbf{134\\%}"],
      },
      {
        name: "escaped dollars inside math",
        input: "$\\text{CM} = \\$1.15 - \\$0.86 = \\mathbf{\\$0.29}$",
        expected: ["\\text{CM} = \\$1.15 - \\$0.86 = \\mathbf{\\$0.29}"],
      },
      {
        name: "escaped backslash before closing dollar",
        input: "Line break $a \\\\$ closes.",
        expected: ["a \\\\"],
      },
      {
        name: "escaped trailing space before closing dollar",
        input: "Control space $a\\ $ closes.",
        expected: ["a\\ "],
      },
      {
        name: "multiline inline math",
        input: "Multiline $a +\nb$ works.",
        expected: ["a +\nb"],
      },
      {
        name: "trailing newline before closing dollar is rejected",
        input: "Not math $a\n$ here.",
        expected: [],
      },
      {
        name: "leading or trailing ASCII space is rejected",
        input: "Not $ x$ and not $x $.",
        expected: [],
      },
      {
        name: "currency pairs are rejected",
        input: "从 $0.50 涨到 **$0.83**，范围 $2 ~ $32 或 $300k~$1M。",
        expected: [],
      },
      {
        name: "currency followed by real math in same paragraph",
        input: "花费 $0.50 且 $x = 1$。",
        expected: ["x = 1"],
      },
      {
        name: "escaped outer dollar adjacent to inline math",
        input: "\\$$a$",
        expected: ["a"],
      },
      {
        name: "double-dollar inline math remains handled by remark-math",
        input: "$$a^2 + b^2 = c^2$$",
        expected: ["a^2 + b^2 = c^2"],
      },
      {
        name: "unmatched double-dollar opener is rejected",
        input: "Unmatched $$a + b$",
        expected: [],
      },
      {
        name: "adjacent double-dollar closer is rejected",
        input: "Adjacent $a + b$$",
        expected: [],
      },
      {
        name: "unclosed trailing escape at EOF is rejected",
        input: "Unclosed $a\\",
        expected: [],
      },
    ];

    for (const testCase of cases) {
      expect(extractInlineMath(testCase.input), testCase.name).toEqual(testCase.expected);
    }
  });
});
