import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import type { MessageItem as Message } from "../../src/shared/domain";

import {
  MessageItem,
  planPreview,
  safeUrlTransform,
} from "../../src/client/components/MessageItem";
import { SessionHeader } from "../../src/client/components/SessionHeader";
import { Timeline } from "../../src/client/components/Timeline";
import { firstPage, SESSION_ID } from "./session.fixtures";

// @vitest-environment jsdom

describe("session reader components", () => {
  it("shows both session IDs in order and closes session information when switching sessions", async () => {
    const user = userEvent.setup();
    const header = (id: string) => <SessionHeader session={{ ...firstPage.session, id }} />;
    const view = render(header("first"));
    const sessionId = screen.getByText("Session ID ·");
    const originalId = screen.getByText("Original session ID ·");
    expect(sessionId).not.toBeVisible();
    await user.click(screen.getByText("Session information"));
    expect(sessionId).toBeVisible();
    expect(sessionId).toHaveTextContent("Session ID · first");
    expect(originalId).toHaveTextContent(`Original session ID · ${firstPage.session.sourceId}`);
    expect(sessionId.nextElementSibling).toBe(originalId);
    view.rerender(header("second"));
    expect(screen.getByText("Session information").closest("details")).not.toHaveAttribute("open");
  });

  it("uses request time for paired user input and response time for an orphan", () => {
    render(
      <Timeline
        items={[
          {
            kind: "user_input",
            stage: "request",
            id: "request",
            ordinal: 1,
            timestamp: "2026-07-28T10:00:00.000Z",
            callId: "paired",
            questions: [],
          },
          {
            kind: "user_input",
            stage: "response",
            outcome: "aborted",
            id: "response",
            ordinal: 2,
            timestamp: "2026-07-28T10:00:01.000Z",
            callId: "paired",
          },
          {
            kind: "user_input",
            stage: "response",
            outcome: "aborted",
            id: "orphan",
            ordinal: 3,
            timestamp: "2026-07-28T10:00:02.000Z",
            callId: "orphan",
          },
        ]}
        sessionId={SESSION_ID}
        hasMore={false}
        loading={false}
        onLoadMore={vi.fn()}
      />,
    );

    expect(
      [...document.querySelectorAll("time")].map((node) => node.getAttribute("datetime")),
    ).toEqual(["2026-07-28T10:00:00.000Z", "2026-07-28T10:00:02.000Z"]);
  });

  it("renders Markdown without raw HTML, external images, or dangerous links", () => {
    render(
      <MessageItem
        item={{
          kind: "message",
          id: "message-9",
          ordinal: 9,
          timestamp: null,
          role: "assistant",
          phase: "response",
          itemType: null,
          markdown:
            "<script>alert(1)</script>\n\n[bad](javascript:alert(1))\n\n![remote](https://tracker.invalid/a.png)\n\n[good](https://example.com)",
        }}
      />,
    );
    expect(document.querySelector("script")).toBeNull();
    expect(document.querySelector("img")).toBeNull();
    expect(screen.getByText("[Image omitted: remote]")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "good" })).toHaveAttribute("rel", "noreferrer");
    expect(screen.queryByRole("link", { name: "bad" })).toBeNull();
    expect(safeUrlTransform("data:text/html,boom")).toBe("");
    expect(safeUrlTransform("file:///tmp/secret")).toBe("");
  });

  it.each([null, "plan"] as const)(
    "preserves blocked Markdown destinations in %s content",
    async (itemType) => {
      const user = userEvent.setup();
      const { container } = render(
        <MessageItem
          planOpen
          item={{
            kind: "message",
            id: "blocked-links",
            ordinal: 1,
            timestamp: null,
            role: "assistant",
            phase: "response",
            itemType,
            markdown: [
              "[**View log**](</tmp/my  log.txt>)",
              "[View report][report]",
              "[Empty]()",
              "[./same](./same)",
              "[**./formatted**](./formatted)",
              "[](./unlabeled)",
              "[Relative](../notes)",
              "[Blocked](file:///tmp/secret)",
              "",
              "[REPORT]: <./my  report.txt>",
            ].join("\n\n"),
          }}
        />,
      );
      expect(container.querySelector("a")).toBeNull();
      expect(container.textContent).not.toContain("/tmp/my  log.txt");
      expect(screen.getByText("Empty").textContent).toBe("Empty");
      expect(screen.getByText("View log", { selector: "strong" })).toBeInTheDocument();
      const cases = [
        ["View log", "/tmp/my  log.txt", "{Enter}"],
        ["View report", "./my  report.txt", " "],
        ["./same", "./same"],
        ["./formatted", "./formatted"],
        ["View link address", "./unlabeled"],
        ["Relative", "../notes"],
        ["Blocked", "file:///tmp/secret"],
      ] as const;
      for (const [name, address, key] of cases) {
        const trigger = screen.getByRole("button", { name });
        if (key) {
          trigger.focus();
          await user.keyboard(key);
        } else {
          await user.click(trigger);
        }
        const dialog = screen.getByRole("dialog", { name });
        const dialogContent = within(dialog);
        expect(dialog.querySelector("code")?.textContent).toBe(address);
        await user.click(dialogContent.getByRole("button", { name: "Copy link" }));
        expect(await navigator.clipboard.readText()).toBe(address);
        await user.click(dialogContent.getByRole("button", { name: "Close link address" }));
        expect(dialog).not.toHaveAttribute("open");
      }
    },
  );

  it("keeps encoded HTTPS URLs and node-scoped artifact links clickable", () => {
    const pathname = window.location.pathname;
    window.history.replaceState(null, "", "/app/nodes/remote/sessions/session-00000000000001");
    try {
      const web = `/web/${"a".repeat(32)}/`;
      const diff = "/diffs/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
      render(
        <MessageItem
          item={{
            kind: "message",
            id: "allowed-links",
            ordinal: 1,
            timestamp: null,
            role: "assistant",
            phase: "response",
            itemType: null,
            markdown: `[HTTPS](<https://example.com/my  log>) [Web](${web}) [Diff](${diff})`,
          }}
        />,
      );
      for (const [name, href] of [
        ["HTTPS", "https://example.com/my%20%20log"],
        ["Web", `/nodes/remote${web}`],
        ["Diff", `/nodes/remote${diff}`],
      ]) {
        const link = screen.getByRole("link", { name });
        expect(link).toHaveAttribute("href", href);
        expect(link).toHaveAttribute("target", "_blank");
        expect(link).toHaveAttribute("rel", "noreferrer");
      }
    } finally {
      window.history.replaceState(null, "", pathname);
    }
  });

  it("renders single-line double-dollar math inline and multiline math as display", () => {
    render(
      <MessageItem
        item={{
          kind: "message",
          id: "message-math",
          ordinal: 10,
          timestamp: null,
          role: "assistant",
          phase: "response",
          itemType: null,
          markdown:
            "Inline $E = mc^2$.\n\n$$a^2 + b^2 = c^2$$\n\n$$\n\\int_0^1 x^2\\,dx = \\frac{1}{3}\n$$",
        }}
      />,
    );

    expect(document.querySelector(".katex")).toBeInTheDocument();
    expect(document.querySelector(".katex-display .katex")).toBeInTheDocument();
    expect(document.querySelectorAll(".katex")).toHaveLength(3);
    expect(document.querySelectorAll(".katex-display .katex")).toHaveLength(1);
    expect(document.querySelector("[node]")).toBeNull();
  });

  it("gives tables, code blocks, and display math independent accessible scroll regions", () => {
    render(
      <MessageItem
        item={{
          kind: "message",
          id: "message-wide-markdown",
          ordinal: 11,
          timestamp: null,
          role: "assistant",
          phase: "response",
          itemType: null,
          markdown: [
            "| Column | Value |",
            "| --- | --- |",
            "| alpha | beta |",
            "",
            "```text",
            "a very wide line that keeps its original code formatting",
            "```",
            "",
            "$$",
            "\\sum_{i=1}^{n} i = \\frac{n(n+1)}{2}",
            "$$",
          ].join("\n"),
        }}
      />,
    );

    const tableRegion = screen.getByRole("region", { name: "Scrollable table" });
    const codeRegion = screen.getByRole("region", { name: "Scrollable code block" });
    const mathRegion = screen.getByRole("region", { name: "Scrollable math formula" });
    expect(tableRegion).toHaveAttribute("tabindex", "0");
    expect(codeRegion).toHaveAttribute("tabindex", "0");
    expect(mathRegion).toHaveAttribute("tabindex", "0");
    expect(tableRegion.querySelector(":scope > table")).toBeInTheDocument();
    expect(codeRegion.querySelector(":scope > pre > code")).toBeInTheDocument();
    expect(mathRegion.querySelector(":scope > .katex-display")).toBeInTheDocument();
    expect(document.querySelector("[node]")).toBeNull();
  });

  it("renders safe <br> line breaks inside markdown tables while still skipping other raw HTML", () => {
    render(
      <MessageItem
        item={{
          kind: "message",
          id: "message-table-br",
          ordinal: 12,
          timestamp: null,
          role: "assistant",
          phase: "response",
          itemType: null,
          markdown: [
            "| Field | Notes |",
            "| --- | --- |",
            "| plain | line 1<br>line 2<br />line 3<BR/>line 4 |",
            "| safe | keep `<br>` in code and skip <br onclick='alert(1)'><b>raw</b> |",
          ].join("\n"),
        }}
      />,
    );

    const cells = screen.getAllByRole("cell");
    expect(cells[1]?.querySelectorAll("br")).toHaveLength(3);
    expect(cells[3]?.querySelectorAll("br")).toHaveLength(0);
    expect(cells[3]?.querySelector("b")).toBeNull();
    expect(cells[3]?.querySelector("code")).toHaveTextContent("<br>");
  });

  it("shows code block language headers and copies raw code without a trailing newline", async () => {
    const user = userEvent.setup();
    render(
      <MessageItem
        item={{
          kind: "message",
          id: "message-code-copy",
          ordinal: 12,
          timestamp: null,
          role: "assistant",
          phase: "response",
          itemType: null,
          markdown: [
            "```bash",
            "npm run lint",
            "npm test",
            "```",
            "",
            "```",
            "plain text",
            "```",
          ].join("\n"),
        }}
      />,
    );

    expect(screen.getByText("bash")).toBeInTheDocument();
    const copyButtons = screen.getAllByRole("button", { name: "Copy code" });
    expect(copyButtons).toHaveLength(2);

    await user.click(copyButtons[0]!);
    expect(await navigator.clipboard.readText()).toBe("npm run lint\nnpm test");
    expect(screen.getAllByRole("status")[0]).toHaveTextContent("Copied");

    await user.click(copyButtons[1]!);
    expect(await navigator.clipboard.readText()).toBe("plain text");
    expect(screen.getAllByRole("status")[1]).toHaveTextContent("Copied");
  });

  it("leaves math syntax in code untouched and keeps invalid math readable", () => {
    render(
      <MessageItem
        item={{
          kind: "message",
          id: "message-math-edge",
          ordinal: 11,
          timestamp: null,
          role: "assistant",
          phase: "response",
          itemType: null,
          markdown: "`$notMath$`\n\n```text\n$$not display math$$\n```\n\n$$\\frac{1}{$$",
        }}
      />,
    );

    expect(screen.getByText("$notMath$")).toBeInTheDocument();
    expect(screen.getByText("$$not display math$$")).toBeInTheDocument();
    expect(document.querySelector("code .katex")).toBeNull();
    expect(document.querySelector(".katex-error")).toHaveTextContent("\\frac{1}{");
  });

  it("keeps currency values out of inline math while supporting escaped dollars inside math", () => {
    render(
      <MessageItem
        item={{
          kind: "message",
          id: "message-math-currency",
          ordinal: 12,
          timestamp: null,
          role: "assistant",
          phase: "response",
          itemType: null,
          markdown: [
            "点击 $0.50 导致 40% 跳失，从 $0.50 暴涨到 **$0.83**；范围 **$2 ~ $32**、$300k~$1M。",
            "",
            "花费 $0.50 且 $x = 1$，单用户净毛利 $\\text{CM} = \\$1.15 - \\$0.86 = \\mathbf{\\$0.29}$，ROAS = $1.15 / 0.86 \\approx \\mathbf{134\\%}$。",
            "",
            "Trailing line break $a \\\\$ still closes.",
          ].join("\n"),
        }}
      />,
    );

    expect(document.querySelector(".katex-error")).toBeNull();
    const annotations = [...document.querySelectorAll(".katex annotation")].map(
      (node) => node.textContent,
    );
    expect(annotations).toEqual([
      "x = 1",
      "\\text{CM} = \\$1.15 - \\$0.86 = \\mathbf{\\$0.29}",
      "1.15 / 0.86 \\approx \\mathbf{134\\%}",
      "a \\\\",
    ]);
    expect(screen.getByText("$0.83").tagName).toBe("STRONG");
    expect(screen.getByText("$2 ~ $32").tagName).toBe("STRONG");
    expect(screen.getByText(/40% 跳失/)).toBeInTheDocument();
    expect(screen.getByText(/\$300k~\$1M/)).toBeInTheDocument();
  });

  it("previews completed plans collapsed and toggles their full Markdown", async () => {
    const user = userEvent.setup();
    render(
      <MessageItem
        item={{
          kind: "message",
          id: "message-plan",
          ordinal: 12,
          timestamp: null,
          role: "assistant",
          phase: "response",
          itemType: "plan",
          markdown:
            "<proposed_plan>\n# Release plan\n\n- First **important** step\n- Read the [docs](https://example.com)\n</proposed_plan>",
        }}
      />,
    );

    const toggle = screen.getByRole("button", { name: /Assistant response · Plan.*Show/ });
    expect(toggle.querySelector(".message-avatar")).toBeNull();
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(document.querySelector(".plan-preview")).toHaveTextContent(
      "Release plan First important step Read the docs",
    );
    expect(document.querySelector(".plan-preview")).not.toHaveTextContent("proposed_plan");
    expect(screen.queryByRole("heading", { name: "Release plan" })).toBeNull();
    const contentId = toggle.getAttribute("aria-controls");
    expect(contentId === null ? null : document.getElementById(contentId)).toBeNull();
    expect(document.querySelector(".plan-preview")).not.toHaveAttribute("id");

    await user.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    const fullContent = document.getElementById(contentId!);
    expect(fullContent).not.toHaveAttribute("hidden");
    expect(screen.getByRole("heading", { name: "Release plan" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "docs" })).toBeInTheDocument();
    expect(document.querySelector(".plan-preview")).toBeNull();

    await user.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(document.querySelector(".plan-preview")).toBeInTheDocument();
    expect(fullContent).toHaveAttribute("hidden");
    await user.click(toggle);
    expect(document.getElementById(contentId!)).toBe(fullContent);
  });

  it("opens the latest plan, preserves manual choices, and resets only for a new plan or session", async () => {
    const user = userEvent.setup();
    const plan = (ordinal: number): Message => ({
      kind: "message",
      id: `plan-${ordinal}`,
      ordinal,
      timestamp: null,
      role: "assistant",
      phase: "response",
      itemType: "plan",
      markdown: `# Plan ${ordinal}`,
    });
    const timeline = (items: Message[], sessionId = SESSION_ID) => (
      <Timeline
        items={items}
        sessionId={sessionId}
        hasMore={false}
        loading={false}
        onLoadMore={vi.fn()}
      />
    );
    const toggle = (ordinal: number) =>
      screen.getAllByRole("button", { name: /Assistant response · Plan/ })[ordinal - 1]!;
    const view = render(timeline([plan(1), plan(2)]));
    expect(toggle(1)).toHaveAttribute("aria-expanded", "false");
    expect(toggle(2)).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByRole("heading", { name: "Plan 2" })).toBeVisible();
    const content = document.getElementById(toggle(2).getAttribute("aria-controls")!);
    await user.click(toggle(1));
    expect(toggle(1)).toHaveAttribute("aria-expanded", "true");
    expect(toggle(2)).toHaveAttribute("aria-expanded", "true");
    view.rerender(
      timeline([
        plan(1),
        { ...plan(2), markdown: "# Updated plan" },
        {
          ...plan(3),
          itemType: null,
        },
      ]),
    );
    expect(toggle(1)).toHaveAttribute("aria-expanded", "true");
    expect(toggle(2)).toHaveAttribute("aria-expanded", "true");
    await user.click(toggle(2));
    view.rerender(timeline([plan(1), plan(2)]));
    expect(toggle(2)).toHaveAttribute("aria-expanded", "false");
    expect(content).toHaveAttribute("hidden");
    view.rerender(timeline([plan(1), plan(2), plan(3)]));
    expect(toggle(1)).toHaveAttribute("aria-expanded", "false");
    expect(toggle(2)).toHaveAttribute("aria-expanded", "false");
    expect(toggle(3)).toHaveAttribute("aria-expanded", "true");
    expect(document.getElementById(toggle(2).getAttribute("aria-controls")!)).toBe(content);
    expect(content).toHaveAttribute("hidden");
    expect(screen.getByRole("heading", { name: "Plan 3" })).toBeVisible();
    await user.click(toggle(1));
    await user.click(toggle(3));
    view.rerender(timeline([plan(1), plan(2), plan(3)], "another-session"));
    expect(toggle(1)).toHaveAttribute("aria-expanded", "false");
    expect(toggle(3)).toHaveAttribute("aria-expanded", "true");
  });

  it("bounds plan previews by Unicode code points and limits parsed source", () => {
    expect(planPreview("😀".repeat(321))).toBe("😀".repeat(319) + "…");
    expect(Array.from(planPreview("界".repeat(2001)))).toHaveLength(320);
    expect(planPreview("[label](" + "x".repeat(2100) + ") SECRET")).not.toContain("SECRET");
    expect(planPreview("😀".repeat(320))).toBe("😀".repeat(320));
  });

  it("uses GFM rules for task lists, strikethrough, and tables in plan previews", () => {
    expect(
      planPreview(
        [
          "- [x] ~~Old step~~ Done",
          "",
          "| Status | Owner |",
          "| --- | --- |",
          "| Ready | Codex |",
        ].join("\n"),
      ),
    ).toBe(["Old step Done", "Status · Owner", "Ready · Codex"].join("\n"));
  });

  it("renders CJK emphasis and strikethrough adjacent to punctuation", () => {
    const { container } = render(
      <MessageItem
        item={{
          kind: "message",
          id: "cjk-markdown",
          ordinal: 1,
          timestamp: null,
          role: "assistant",
          phase: "response",
          itemType: null,
          markdown: [
            "而**飞地（Enclave）**证明，这是**“全链路”**隐私，做到**可复现构建（Reproducible Builds）**并写入**透明度日志**。",
            "",
            "含代码**`foo**bar`（测试）**后文，含链接**[文档](https://example.com)（说明）**后文，~~旧方案（v1）~~新方案。",
            "",
            "2~3 小时流程，2~3 GB 资产。",
            "",
            "（~60 次请求）：**~$0.00002**",
            "",
            "纯英文foo**bar)**baz不误伤",
          ].join("\n"),
        }}
      />,
    );

    expect([...container.querySelectorAll("strong")].map((node) => node.textContent)).toEqual([
      "飞地（Enclave）",
      "“全链路”",
      "可复现构建（Reproducible Builds）",
      "透明度日志",
      "foo**bar（测试）",
      "文档（说明）",
      "~$0.00002",
    ]);
    expect([...container.querySelectorAll("del")].map((node) => node.textContent)).toEqual([
      "旧方案（v1）",
    ]);
    expect(container.querySelector("code")?.textContent).toBe("foo**bar");
    expect(screen.getByRole("link", { name: "文档" })).toHaveAttribute(
      "href",
      "https://example.com",
    );
    expect(container).toHaveTextContent("2~3 小时流程，2~3 GB 资产。");
    expect(container).toHaveTextContent("（~60 次请求）：~$0.00002");
    expect(container).toHaveTextContent("纯英文foo**bar)**baz不误伤");
  });

  it("strips CJK bold and strikethrough markers in plan previews", () => {
    expect(
      planPreview("而**飞地（Enclave）**证明，这是**“全链路”**隐私，~~旧方案（v1）~~新方案。"),
    ).toBe("而飞地（Enclave）证明，这是“全链路”隐私，旧方案（v1）新方案。");
    expect(planPreview("30~60 分钟流程，~500 MB 资产。")).toBe("30~60 分钟流程，~500 MB 资产。");
  });
});

it("only displays optional task and context window metadata inside session information when available", async () => {
  const header = (
    overrides: Partial<Pick<typeof firstPage.session, "taskName" | "contextWindow">> = {},
  ) => <SessionHeader session={{ ...firstPage.session, ...overrides }} />;
  const view = render(header());
  expect(screen.queryByText("Task")).not.toBeInTheDocument();
  expect(screen.queryByText(/Context window/)).not.toBeInTheDocument();

  view.rerender(
    header({
      taskName: "Cross-project release",
      contextWindow: { currentTokens: 28500, maxTokens: 258400 },
    }),
  );
  expect(screen.getByText("Cross-project release")).not.toBeVisible();
  await userEvent.click(screen.getByText("Session information"));
  expect(screen.getByText("Cross-project release")).toBeVisible();
  expect(screen.getByText("28,500 / 258,400 tokens (11%)")).toBeVisible();

  view.rerender(header({ contextWindow: { currentTokens: 17258, maxTokens: null } }));
  expect(screen.queryByText("Cross-project release")).not.toBeInTheDocument();
  expect(screen.getByText("17,258 tokens")).toBeVisible();

  view.rerender(header());
  expect(screen.queryByText("17,258 tokens")).not.toBeInTheDocument();
});
