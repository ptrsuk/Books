import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { getApi } from "../session";
import { useBookPart } from "../look";
import { useDialogFocus } from "../ui/dialog";
import { BackIcon, CloseIcon, PersonIcon } from "../ui/icons";
import { messageOf } from "./data";
import { PLANS, usedLine } from "./usage";
import { answerPieces, latelyAt, onPage, peopleAt, storyAt, type At, type BookNotes, type Person, type Spotted } from "./notes";
import { ReadAhead } from "./ReadAhead";
import type { AiAbout, AiAnswer, AiAsk, AskKind } from "./types";
import "./ai.css";

/** Where the reader is: the page they see, or the moment they hear. */
export interface Here {
  page: At;
  end: At;
  /** Where the chapter begins. */
  chapter?: At;
}

export type CompanionTab = "people" | "story" | "ask";

export interface Turn {
  question: string;
  answer: AiAnswer | null;
  problem?: string;
}

interface Going {
  /** What a place is called: "Page 47", "2:03:11". */
  label: (spot: Spotted) => string | null;
  onGo: (spot: Spotted) => void;
}

interface Props extends Going {
  editionId: string;
  ai: AiAbout;
  notes: BookNotes | null;
  onReload: () => void;
  here: Here;
  start: { tab: CompanionTab; who?: number; ask?: AskKind };
  /** What was asked in this book so far, kept by the reader while it is open. */
  turns: Turn[];
  onTurns: (change: (turns: Turn[]) => Turn[]) => void;
  onClose: () => void;
}

const TABS: { id: CompanionTab; label: string }[] = [
  { id: "people", label: "People" },
  { id: "story", label: "Story" },
  { id: "ask", label: "Ask" },
];

/** People and places, the story so far and questions about the book: only as far as it has been read. */
export function Companion(props: Props) {
  const { onClose } = props;
  const box = useDialogFocus<HTMLElement>();
  const look = useBookPart();
  return (
    <div
      className="scrim clear"
      onClick={(event) => event.target === event.currentTarget && onClose()}
      onKeyDown={(event) => {
        if (event.key !== "Escape") return;
        event.stopPropagation();
        onClose();
      }}
    >
      <aside className="drawer glass companion" {...look} role="dialog" ref={box} aria-label="About this book">
        <About {...props} />
      </aside>
    </div>
  );
}

/** The same beside the page, going along with it as the pages turn. */
export function CompanionBeside(props: Props) {
  return (
    <aside className="drawer beside companion" {...useBookPart()} aria-label="About this page">
      <About {...props} />
    </aside>
  );
}

function About(props: Props) {
  const { ai, notes, here, onClose } = props;
  const [tab, setTab] = useState(props.start.tab);
  const people = useMemo(() => (notes ? peopleAt(notes, here.page, here.end) : []), [notes, here]);
  return (
    <>
      <button className="icon-button pin" aria-label="Close" onClick={onClose}>
        <CloseIcon width={18} height={18} />
      </button>
      <div className="segmented" role="group" aria-label="Show">
        {TABS.map((each) => (
          <button key={each.id} aria-pressed={each.id === tab} onClick={() => setTab(each.id)}>
            {each.label}
          </button>
        ))}
      </div>
      {tab === "people" && <People {...props} people={people} />}
      {tab === "story" && <Story {...props} />}
      {tab === "ask" && <Questions {...props} />}
      {ai.on && ai.allowed && (
        <p className="ai-note">
          Written by {ai.model}{ai.plan ? ` (${PLANS[ai.plan].toLowerCase()})` : ""}, from the pages up to where you are. It can be wrong.
        </p>
      )}
    </>
  );
}

/** What stands in for notes that are not there yet. */
function NotYet({ editionId, ai, notes, onReload, children }: Pick<Props, "editionId" | "ai" | "notes" | "onReload"> & { children: ReactNode }) {
  if (!notes || notes.state === "failed") {
    return ai.on && ai.allowed ? (
      <ReadAhead editionId={editionId} ai={ai} onChange={onReload} />
    ) : (
      <p className="drawer-empty">This book has not been read ahead, so there is nothing to show here.</p>
    );
  }
  return <p className="drawer-empty">{children}</p>;
}

function People({ people, start, ...props }: Props & { people: Person[] }) {
  const [open, setOpen] = useState(start.who ?? null);
  const [kind, setKind] = useState<Person["kind"]>("person");
  const shown = open === null ? undefined : people.find((each) => each.id === open);
  if (shown) {
    return (
      <>
        <button className="ai-back" onClick={() => setOpen(null)}>
          <BackIcon width={18} height={18} /> Everyone so far
        </button>
        <PersonDetails person={shown} onOpen={setOpen} {...props} />
      </>
    );
  }
  if (people.length === 0) {
    return (
      <NotYet {...props}>
        {props.notes && props.notes.done < 1 ? "The book is being read ahead. The first people show up here in a few minutes." : "Nobody yet. The list grows as you read."}
      </NotYet>
    );
  }
  const kinds = (["person", "place", "other"] as const).filter((each) => people.some((person) => person.kind === each));
  const of = kinds.includes(kind) ? kind : kinds[0]!;
  const now = onPage(props.notes!, people, props.here.page);
  const lately = latelyAt(props.notes!, props.here.end, props.here.chapter);
  const row = (person: Person) => (
    <li key={person.id}>
      <button onClick={() => setOpen(person.id)}>
        <b>{person.name}</b>
        <span>{person.notes.at(-1) ?? person.ties[0]?.how ?? ""}</span>
      </button>
    </li>
  );
  return (
    <>
      {!props.notes!.audio && (
        <section className="ai-page">
          <h2>On this page</h2>
          {now.length > 0 ? <ul className="ai-people">{now.map(row)}</ul> : <p className="drawer-empty">Nobody you have met is named here.</p>}
          {lately.told.length > 0 && (
            <>
              <h2>{lately.inChapter ? "This chapter so far" : "Just before"}</h2>
              {lately.told.map((text) => (
                <p key={text}>{text}</p>
              ))}
            </>
          )}
          <h2>Everyone so far</h2>
        </section>
      )}
      {kinds.length > 1 && (
        <div className="ai-kinds" role="group" aria-label="Which">
          {kinds.map((each) => (
            <button key={each} className="ai-chip" aria-pressed={each === of} onClick={() => setKind(each)}>
              {each === "person" ? "People" : each === "place" ? "Places" : "Other"}
            </button>
          ))}
        </div>
      )}
      <ul className="ai-people">
        {people.filter((person) => person.kind === of).map(row)}
      </ul>
      {props.notes && (props.notes.state === "queued" || props.notes.state === "running") && (
        <p className="ai-note" role="status">
          Still reading ahead: {props.notes.done} of {props.notes.total} parts.
        </p>
      )}
      {props.notes?.state === "failed" && props.ai.allowed && <ReadAhead editionId={props.editionId} ai={props.ai} onChange={props.onReload} />}
    </>
  );
}

function PersonDetails({ person, onOpen, label, onGo, brief }: Going & { person: Person; onOpen: (id: number) => void; brief?: boolean }) {
  const notes = brief ? person.notes.slice(-2) : person.notes;
  const place = (spot: Spotted | null, title: string) => {
    if (!spot) return null;
    const name = label(spot);
    return (
      <button className="button small" onClick={() => onGo(spot)}>
        {title}
        {name ? `: ${name}` : ""}
      </button>
    );
  };
  return (
    <div className="ai-person">
      <h2>{person.name}</h2>
      {person.also.length > 0 && !brief && <p className="ai-also">Also called {person.also.join(", ")}</p>}
      {notes.length > 0 ? (
        <ul>
          {notes.map((note, index) => (
            <li key={index}>{note}</li>
          ))}
        </ul>
      ) : (
        <p className="drawer-empty">Mentioned, and no more than that so far.</p>
      )}
      {person.ties.length > 0 && (
        <dl>
          {person.ties.slice(0, brief ? 3 : undefined).map((tie) => (
            <div key={tie.id}>
              <dt>
                <button onClick={() => onOpen(tie.id)}>{tie.name}</button>
              </dt>
              <dd>{tie.how}</dd>
            </div>
          ))}
        </dl>
      )}
      <div className="ai-places">
        {place(person.last, "Last seen")}
        {!brief && place(person.first, "First met")}
      </div>
    </div>
  );
}

function Story({ start, ...props }: Props) {
  const { notes, here, label, onGo, ai } = props;
  const [kind, setKind] = useState<AskKind | null>(start.ask ?? null);
  /** Asked again further on, it is another answer. */
  const [round, setRound] = useState(0);
  const story = useMemo(() => (notes ? storyAt(notes, here.end) : []), [notes, here]);
  const buttons: [AskKind, string][] = [["recent", "What just happened?"], ...(here.chapter ? [["chapter", "This chapter"] as [AskKind, string]] : []), ["story", "The story so far"]];
  return (
    <>
      {ai.on && ai.allowed && (
        <>
          <div className="ai-kinds" role="group" aria-label="Sum up">
            {buttons.map(([each, title]) => (
              <button key={each} className="ai-chip" aria-pressed={kind === each} onClick={() => (setKind(each), setRound((n) => n + 1))}>
                {title}
              </button>
            ))}
          </div>
          {kind && <Answered key={`${kind} ${round}`} {...props} kind={kind} />}
        </>
      )}
      {story.length > 0 ? (
        <section className="ai-story">
          <h2>As you read</h2>
          <ol>
            {story.map((each) => {
              const name = label(each.from);
              return (
                <li key={`${each.from.href}-${each.from.offset}-${each.from.audioMs}`}>
                  <p>{each.text}</p>
                  <button onClick={() => onGo(each.from)}>{name ? `From ${name.toLowerCase()}` : "Go there"}</button>
                </li>
              );
            })}
          </ol>
        </section>
      ) : (
        <NotYet {...props}>A summary is added here for every few pages you read.</NotYet>
      )}
    </>
  );
}

/** Asks once, and shows the answer. */
function Answered({ editionId, here, kind, text, label, onGo }: Pick<Props, "editionId" | "here"> & Going & { kind: AskKind; text?: string }) {
  const [answer, setAnswer] = useState<AiAnswer | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [again, setAgain] = useState(0);
  // The place where it was asked, not wherever a playing audiobook has got to since.
  const at = useRef(here);
  useEffect(() => {
    const stop = new AbortController();
    setProblem(null);
    const ask: AiAsk = { kind, at: at.current.end, from: at.current.chapter, text };
    getApi()
      .askBook(editionId, ask, stop.signal)
      .then(setAnswer, (error) => stop.signal.aborted || setProblem(messageOf(error)));
    return () => stop.abort();
  }, [editionId, kind, text, again]);
  if (problem) return <Trouble problem={problem} onAgain={() => setAgain((n) => n + 1)} />;
  if (!answer) return <Thinking />;
  return <Answer answer={answer} label={label} onGo={onGo} />;
}

const Trouble = ({ problem, onAgain }: { problem: string; onAgain?: () => void }) => (
  <div className="notice ai-trouble" role="alert">
    <p>{problem}</p>
    {onAgain && (
      <button className="button small" onClick={onAgain}>
        Try again
      </button>
    )}
  </div>
);

function Thinking() {
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    const timer = window.setTimeout(() => setSlow(true), 12_000);
    return () => window.clearTimeout(timer);
  }, []);
  return (
    <p className="ai-thinking" role="status">
      <span className="spinner" /> {slow ? "Still thinking. A model at home can take a minute." : "Thinking…"}
    </p>
  );
}

function Answer({ answer, label, onGo }: Going & { answer: AiAnswer }) {
  const places = new Map(answer.places.map((place) => [place.number, place]));
  const spot = (number: number): Spotted => {
    const place = places.get(number)!;
    return { href: place.href, offset: place.offset, audioMs: place.audio_ms };
  };
  return (
    <div className="ai-answer" aria-live="polite">
      {answerPieces(answer.answer, new Set(places.keys())).map((line, index) => (
        <p key={index}>
          {line.map((piece, at) =>
            piece.to === undefined ? (
              piece.text
            ) : (
              <button
                key={at}
                className="ai-cite"
                title={places.get(piece.to)!.text}
                aria-label={`Go to where it says so${label(spot(piece.to)) ? `, ${label(spot(piece.to))}` : ""}`}
                onClick={() => onGo(spot(piece.to!))}
              >
                {label(spot(piece.to))?.replace(/^Page /, "p. ") ?? piece.text}
              </button>
            ),
          )}
        </p>
      ))}
      {answer.used && <p className="ai-note">{usedLine(answer.used)}</p>}
    </div>
  );
}

const SUGGESTIONS = ["Who are the main characters so far?", "Why did that just happen?", "What do we know about where this takes place?"];

function Questions({ editionId, ai, here, label, onGo, turns, onTurns }: Props) {
  const [text, setText] = useState("");
  const foot = useRef<HTMLFormElement>(null);
  const waiting = turns.some((turn) => !turn.answer && !turn.problem);
  useEffect(() => {
    // Not handed back: in newer browsers scrolling answers with a promise.
    void foot.current?.scrollIntoView({ block: "nearest" });
  }, [turns]);
  if (!ai.on || !ai.allowed) return <p className="drawer-empty">Asking needs the server and its AI service.</p>;
  const ask = (question: string) => {
    const asked = question.trim();
    if (!asked || waiting) return;
    setText("");
    const before = turns.flatMap((turn) => (turn.answer ? [{ question: turn.question, answer: turn.answer.answer }] : [])).slice(-3);
    onTurns((now) => [...now, { question: asked, answer: null }]);
    const settle = (change: Partial<Turn>) => onTurns((now) => now.map((turn, index) => (index === now.length - 1 ? { ...turn, ...change } : turn)));
    getApi()
      .askBook(editionId, { kind: "question", at: here.end, from: here.chapter, text: asked, before })
      .then(
        (answer) => settle({ answer }),
        (error) => settle({ problem: messageOf(error) }),
      );
  };
  return (
    <>
      {turns.length === 0 && (
        <>
          <p className="drawer-empty">Ask anything about the pages you have read. What comes later stays a secret.</p>
          <div className="ai-suggestions">
            {SUGGESTIONS.map((each) => (
              <button key={each} className="ai-chip" onClick={() => ask(each)}>
                {each}
              </button>
            ))}
          </div>
        </>
      )}
      {turns.map((turn, index) => (
        <div className="ai-turn" key={index}>
          <h2>{turn.question}</h2>
          {turn.problem ? <Trouble problem={turn.problem} /> : turn.answer ? <Answer answer={turn.answer} label={label} onGo={onGo} /> : <Thinking />}
        </div>
      ))}
      <form
        className="ai-ask"
        ref={foot}
        onSubmit={(event) => {
          event.preventDefault();
          ask(text);
        }}
      >
        <input className="input" value={text} maxLength={900} placeholder="Ask about the book" aria-label="Your question" onChange={(event) => setText(event.target.value)} />
        <button className="button primary" disabled={!text.trim() || waiting}>
          Ask
        </button>
      </form>
    </>
  );
}

/** "Who's this?": a card over the page, for the name that was pointed at. */
export function WhoCard({
  text,
  people,
  onMore,
  onClose,
  ...props
}: Pick<Props, "editionId" | "ai" | "here"> & Going & { text: string; people: Person[]; onMore: (id: number) => void; onClose: () => void }) {
  const box = useDialogFocus<HTMLElement>();
  const can = props.ai.on && props.ai.allowed;
  // Two people may share a name: the reader picks.
  const [picked, setPicked] = useState<number | null>(people.length === 1 ? people[0]!.id : null);
  const person = people.find((each) => each.id === picked);
  const [asking, setAsking] = useState(people.length === 0 && can);
  return (
    <div
      className="scrim clear"
      onClick={(event) => event.target === event.currentTarget && onClose()}
      onKeyDown={(event) => {
        if (event.key !== "Escape") return;
        event.stopPropagation();
        onClose();
      }}
    >
      <section className="footnote glass ai-who" role="dialog" ref={box} aria-label={`Who is ${text}?`} tabIndex={-1}>
        <div className="footnote-text">
          {person ? (
            <PersonDetails person={person} brief onOpen={onMore} label={props.label} onGo={props.onGo} />
          ) : (
            <h2>
              <PersonIcon /> {text}
            </h2>
          )}
          {!person && people.length > 1 && (
            <ul className="ai-people">
              {people.slice(0, 6).map((each) => (
                <li key={each.id}>
                  <button onClick={() => setPicked(each.id)}>
                    <b>{each.name}</b>
                    <span>{each.notes.at(-1) ?? ""}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
          {asking && <Answered {...props} kind="who" text={text} />}
          {people.length === 0 && !can && <p>Nothing is known about this name yet.</p>}
        </div>
        <div className="footnote-buttons">
          {person && can && !asking && (
            <button className="button small" onClick={() => setAsking(true)}>
              Tell me more
            </button>
          )}
          {person && (
            <button className="button small" onClick={() => onMore(person.id)}>
              Everything so far
            </button>
          )}
          <button className="button small primary" onClick={onClose}>
            Close
          </button>
        </div>
      </section>
    </div>
  );
}
