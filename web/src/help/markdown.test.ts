import { describe, expect, it } from "vitest";
import guide from "../../../docs/https.md?raw";
import { inline, parse, plain, type Block } from "./markdown";

describe("markdown", () => {
  it("reads headings, paragraphs over several lines, and what is within a line", () => {
    expect(parse("# Title\n\nOne line\nand another, with **bold**, `code` and [a link](https://example.org).")).toEqual([
      { kind: "heading", level: 1, children: [{ kind: "text", text: "Title" }] },
      {
        kind: "paragraph",
        children: [
          { kind: "text", text: "One line and another, with " },
          { kind: "strong", children: [{ kind: "text", text: "bold" }] },
          { kind: "text", text: ", " },
          { kind: "code", text: "code" },
          { kind: "text", text: " and " },
          { kind: "link", href: "https://example.org", children: [{ kind: "text", text: "a link" }] },
          { kind: "text", text: "." },
        ],
      },
    ]);
  });

  it("keeps a paragraph and a code block inside the list item they belong to", () => {
    const [list, after] = parse("1. First\n   step, continued.\n2. Second:\n\n   ```sh\n   run --this\n   ```\n\n   Then wait.\n3. Third\n\nAfter the list.");
    expect(list).toMatchObject({ kind: "list", ordered: true });
    const items = (list as Extract<Block, { kind: "list" }>).items;
    expect(items).toHaveLength(3);
    expect(items[0]).toEqual([{ kind: "paragraph", children: [{ kind: "text", text: "First step, continued." }] }]);
    expect(items[1]!.map((block) => block.kind)).toEqual(["paragraph", "code", "paragraph"]);
    expect(items[1]![1]).toEqual({ kind: "code", text: "run --this" });
    expect(after).toMatchObject({ kind: "paragraph" });
  });

  it("tells bullets from numbers and keeps code as written", () => {
    const blocks = parse("- a\n- b\n\n```\nbooks.example.org {\n\treverse_proxy books:8080\n}\n```");
    expect(blocks[0]).toMatchObject({ kind: "list", ordered: false });
    expect(blocks[1]).toEqual({ kind: "code", text: "books.example.org {\n    reverse_proxy books:8080\n}" });
  });

  it("gives a heading's words", () => {
    expect(plain(inline("The **easy** way: `serve`"))).toBe("The easy way: serve");
  });
});

describe("the HTTPS guide", () => {
  const blocks = parse(guide);
  const kinds = (level: number) =>
    blocks.filter((block) => block.kind === "heading" && block.level === level).map((block) => plain((block as Extract<Block, { kind: "heading" }>).children));

  it("is read whole: its title, its sections and both sets of steps", () => {
    expect(kinds(1)).toEqual(["Giving Earmark an HTTPS address"]);
    expect(kinds(2)).toEqual(["The easy way: Tailscale Serve", "With a reverse proxy: Caddy", "After changing address", "Checking it worked"]);
    const steps = blocks.filter((block) => block.kind === "list" && block.ordered) as Extract<Block, { kind: "list" }>[];
    expect(steps.map((list) => list.items.length)).toEqual([5, 4]);
    // The command is inside its step, not adrift after the list.
    expect(steps[0]!.items[3]!.some((block) => block.kind === "code" && block.text === "tailscale serve --bg 8080")).toBe(true);
  });

  it("has nothing left over that would show as raw Markdown", () => {
    const text = JSON.stringify(blocks.map((block) => (block.kind === "code" ? null : block)));
    expect(text).not.toMatch(/\*\*|\]\(|```/);
  });
});
