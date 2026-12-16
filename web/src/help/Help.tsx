import type { ReactNode } from "react";
import guide from "../../../docs/https.md?raw";
import { goBack } from "../router";
import { BackIcon } from "../ui/icons";
import { parse, plain, type Block, type Inline } from "./markdown";
import "./help.css";

// The project's own guides, shown inside the reader: the same file as in
// docs/, so the two cannot drift apart, and readable by someone who cannot
// see the repository.

const GUIDES = { https: guide } as const;
export type GuideName = keyof typeof GUIDES;
export const isGuide = (name: string): name is GuideName => name in GUIDES;

function words(children: Inline[]): ReactNode {
  return children.map((each, index) => {
    if (each.kind === "text") return each.text;
    if (each.kind === "code") return <code key={index}>{each.text}</code>;
    if (each.kind === "strong") return <strong key={index}>{words(each.children)}</strong>;
    // Only links out to the web lead anywhere from here. One to another file
    // of the documentation is shown as its words.
    if (!/^https:\/\//.test(each.href)) return <span key={index}>{words(each.children)}</span>;
    return (
      <a key={index} href={each.href} target="_blank" rel="noreferrer">
        {words(each.children)}
      </a>
    );
  });
}

function blocks(all: Block[]): ReactNode {
  return all.map((block, index) => {
    if (block.kind === "heading") {
      // The page's own bar carries the title; sections start at h2.
      const Tag = block.level <= 2 ? "h2" : "h3";
      return <Tag key={index}>{words(block.children)}</Tag>;
    }
    if (block.kind === "paragraph") return <p key={index}>{words(block.children)}</p>;
    if (block.kind === "code") {
      return (
        <pre key={index} tabIndex={0}>
          <code>{block.text}</code>
        </pre>
      );
    }
    const List = block.ordered ? "ol" : "ul";
    return (
      <List key={index}>
        {block.items.map((item, at) => (
          <li key={at}>{blocks(item)}</li>
        ))}
      </List>
    );
  });
}

export function Help({ name }: { name: GuideName }) {
  const all = parse(GUIDES[name]);
  const first = all[0];
  const title = first?.kind === "heading" && first.level === 1 ? plain(first.children) : "Help";
  return (
    <>
      <header className="topbar glass" style={{ paddingLeft: 8 }}>
        <button className="icon-button" aria-label="Back" onClick={() => (window.history.length > 1 ? window.history.back() : goBack())}>
          <BackIcon />
        </button>
        <h1>{title}</h1>
      </header>
      <main className="page">
        <article className="help card">{blocks(first?.kind === "heading" && first.level === 1 ? all.slice(1) : all)}</article>
      </main>
    </>
  );
}
