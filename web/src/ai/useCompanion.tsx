import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { Work } from "../api/types";
import { getSync } from "../sync";
import { PeopleIcon } from "../ui/icons";
import { showToast } from "../ui/toasts";
import { Companion, CompanionBeside, WhoCard, type CompanionTab, type Here, type Turn } from "./Companion";
import { useAi, useNotes } from "./data";
import { calledBy, daysAway, mayBeName, namesIn, peopleAt, type Spotted } from "./notes";
import type { AskKind } from "./types";

interface Asked {
  tab: CompanionTab;
  who?: number;
  ask?: AskKind;
}

/**
 * People, story and questions for an open book, whichever way it is open.
 * `here` is null until the place in it is known.
 */
export function useCompanion({ work, editionId, here, label, onGo, beside = null, onBeside }: { work: Work | null; editionId: string; here: Here | null; label: (spot: Spotted) => string | null; onGo: (spot: Spotted) => void; /** Whether it stands beside the page; null or left out where it cannot. */ beside?: boolean | null; onBeside?: (keep: boolean) => void }) {
  const ai = useAi();
  const { notes, reload } = useNotes(editionId, ai.on);
  const [open, setOpen] = useState<Asked | null>(null);
  /** What to show beside the page, and how often that was asked for. */
  const [side, setSide] = useState<Asked & { round: number }>({ tab: "people", round: 0 });
  const [name, setName] = useState<string | null>(null);
  /** Whose name was tapped, when that is known. */
  const [whose, setWhose] = useState<number | null>(null);
  const [turns, setTurns] = useState<Turn[]>([]);
  const can = ai.on && ai.allowed;
  /** Beside the page, once it is wanted there: also in the moment before the page is known, so that it does not move. */
  const docked = beside === true && (can || notes !== null);
  const show = (asked: Asked) => {
    if (beside === null) return setOpen(asked);
    setSide((was) => ({ ...asked, round: was.round + 1 }));
    if (!beside) onBeside?.(true);
  };
  const available = here !== null && (can || notes !== null);

  // How long the book lay untouched, from the place that was kept: noted
  // before opening it saves a new one.
  const away = useRef<number | null | undefined>(undefined);
  if (away.current === undefined && work) {
    const rows = work.editions.flatMap((edition) => getSync().get(edition.id) ?? []);
    const latest = rows.sort((a, b) => b.updated_at - a.updated_at)[0];
    away.current = daysAway(latest, Date.now());
  }
  const showNow = useRef(show);
  showNow.current = show;
  const offered = useRef(false);
  const ready = can && here !== null;
  useEffect(() => {
    if (!ready || !away.current || offered.current) return;
    offered.current = true;
    showToast(
      {
        title: `Previously on ${work?.title ?? "this book"}…`,
        detail: `You were last here ${away.current} days ago. Want a short reminder?`,
        action: { label: "Remind me", run: () => showNow.current({ tab: "story", ask: "recap" }) },
        dismissLabel: "No",
      },
      { key: "recap" },
    );
  }, [ready, work]);

  const people = useMemo(() => {
    if (name === null || !notes || !here) return [];
    const met = peopleAt(notes, here.page, here.end);
    const one = met.filter((person) => person.id === whose);
    return one.length > 0 ? one : calledBy(met, name);
  }, [name, whose, notes, here]);
  /** Where the people met so far are named in this chapter. */
  const names = useMemo(() => (notes && here ? namesIn(notes, here.end) : []), [notes, here]);
  const close = () => {
    setOpen(null);
    setName(null);
  };
  const going = {
    label,
    onGo: (spot: Spotted) => {
      close();
      onGo(spot);
    },
  };

  let layer: ReactNode = null;
  if (here && open) {
    layer = <Companion editionId={editionId} ai={ai} notes={notes} onReload={reload} here={here} start={open} turns={turns} onTurns={setTurns} onClose={close} {...going} />;
  } else if (here && name !== null) {
    layer = (
      <WhoCard
        key={name}
        text={name}
        people={people}
        editionId={editionId}
        ai={ai}
        here={here}
        onMore={(id) => {
          setName(null);
          show({ tab: "people", who: id });
        }}
        onClose={close}
        {...going}
      />
    );
  }
  const shown = { editionId, ai, notes, onReload: reload, turns, onTurns: setTurns, label, onGo };
  return {
    available,
    docked,
    /** The panel beside the page. */
    side: docked ? here ? <CompanionBeside key={side.round} {...shown} here={here} start={side} onClose={() => onBeside?.(false)} /> : <aside className="drawer beside companion" aria-hidden="true" /> : null,
    isOpen: layer !== null,
    open: (asked: Asked = { tab: "people" }) => show(asked),
    close,
    names,
    /** Whether anybody in this book is known. */
    knows: notes !== null && notes.names.length > 0,
    /** Tells who somebody is whose name was tapped. */
    tell: (id: number, text: string) => {
      if (docked) return show({ tab: "people", who: id });
      setWhose(id);
      setName(text);
    },
    /** Asks who a selected name is, or undefined when it is no name or there is nothing to ask. */
    whoIs: (text: string) => {
      const asked = text.trim().replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "");
      return available && mayBeName(asked) ? () => (setWhose(null), setName(asked)) : undefined;
    },
    button: available ? (
      <button className="icon-button" aria-label="People, story and questions" title="People, story and questions" aria-expanded={beside === null ? undefined : docked} onClick={() => (docked ? onBeside?.(false) : show({ tab: "people" }))}>
        <PeopleIcon />
      </button>
    ) : null,
    layer,
  };
}
