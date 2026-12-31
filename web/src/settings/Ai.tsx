import { useEffect, useRef, useState, type FormEvent } from "react";
import { dollars, learnAi, messageOf } from "../ai/data";
import type { AiBook } from "../ai/notes";
import type { AiAbout, AiDraft, AiModel, AiProvider, AiTest, AiUsage } from "../ai/types";
import { aboutPlan, amount, charged, monthLine, PLANS, SERVICE_PAGES, usedLine, WHAT } from "../ai/usage";
import { getApi, useSession } from "../session";
import { showToast } from "../ui/toasts";

interface Choice {
  id: AiProvider;
  title: string;
  about: string;
  /** Where to get a key. */
  keys?: { url: string; label: string };
  /** An address of one's own, with an example. */
  address?: string;
  /** Runs without a key and for nothing. */
  home?: boolean;
  /** Has a free plan beside the paid one, and does not tell which a key is on. */
  plans?: boolean;
}

const CHOICES: Choice[] = [
  {
    id: "google",
    title: "Google Gemini",
    about: "Has a free plan, enough to start with, and a paid one. On the free one Google may use what is sent to improve its products.",
    plans: true,
    keys: { url: "https://aistudio.google.com/apikey", label: "Get a key from Google AI Studio" },
  },
  {
    id: "openrouter",
    title: "OpenRouter",
    about: "One account with nearly every model on it. You put a few dollars on it and they are used up as you go.",
    keys: { url: "https://openrouter.ai/settings/keys", label: "Get a key from OpenRouter" },
  },
  {
    id: "anthropic",
    title: "Anthropic Claude",
    about: "Paid by use. A Claude subscription does not include this; the key comes from the Console.",
    keys: { url: "https://platform.claude.com/settings/keys", label: "Get a key from the Claude Console" },
  },
  {
    id: "openai",
    title: "OpenAI",
    about: "Paid by use. A ChatGPT subscription does not include this; the key comes from the platform page.",
    keys: { url: "https://platform.openai.com/api-keys", label: "Get a key from OpenAI" },
  },
  {
    id: "ollama",
    title: "Ollama, at home",
    about: "Free, and the text stays at home. Needs a computer with a good graphics card that is on while books are read ahead; most NAS boxes are too slow for it.",
    address: "192.168.1.20:11434",
    home: true,
  },
  {
    id: "custom",
    title: "Another service",
    about: "Anything that speaks the OpenAI way: LM Studio, llama.cpp, vLLM and many others.",
    address: "https://example.org/v1",
  },
];

/** An amount as people type it, "$5" too; not a number at all for anything else. */
const number = (text: string) => (text.trim() === "" ? null : Number(text.replace(/\$|usd|dollars?|\s/gi, "").replace(",", ".") || "?"));

/** Administrators: the AI service behind people, story and questions. */
export function AiCard() {
  const admin = useSession()!.user.is_admin;
  const [about, setAbout] = useState<AiAbout | null>(null);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!admin) return;
    void getApi()
      .ai()
      .then(setAbout, () => {});
  }, [admin]);
  if (!admin || !about) return null;
  const set = about.settings;
  const choice = CHOICES.find((each) => each.id === set?.provider);
  const learnt = (found: AiAbout) => {
    setAbout(found);
    learnAi(found);
  };
  const off = () => {
    if (!window.confirm("Turn this off and forget the key? What was found in your books stays.")) return;
    getApi()
      .setAi({ provider: null })
      .then(learnt, (error) => showToast({ title: "That could not be saved", detail: messageOf(error) }));
  };
  return (
    <section className="card" aria-label="AI">
      <h3>AI</h3>
      <div className="row">
        <div className="label">
          {set ? `${choice?.title ?? set.provider} · ${set.model}` : "Who's this? What just happened?"}
          <small>
            {set
              ? `The text of a book goes to ${about.host} when it is prepared, or when somebody asks about it.`
              : "Tap a name to see who it is, get a reminder of the story so far, and ask questions, without spoilers. It needs an AI service: one online, with a key of your own, or one at home."}
          </small>
        </div>
        <div className="row-buttons">
          {set && !open && (
            <button className="button small danger" onClick={off}>
              Turn off
            </button>
          )}
          {!open && (
            <button className="button small" onClick={() => setOpen(true)}>
              {set ? "Change" : "Set up"}
            </button>
          )}
        </div>
      </div>
      {open && (
        <SetUp
          set={set}
          plan={about.plan}
          onDone={(found) => {
            if (found) learnt(found);
            setOpen(false);
          }}
        />
      )}
      {set && !open && <Usage about={about} set={set} />}
      {set && <Books />}
    </section>
  );
}

/** Which plan it is on, and how much of it was used. */
function Usage({ about, set }: { about: AiAbout; set: NonNullable<AiAbout["settings"]> }) {
  const [usage, setUsage] = useState<AiUsage | null>(null);
  useEffect(() => {
    let alive = true;
    const load = () =>
      void getApi()
        .aiUsage()
        .then(
          (found) => alive && setUsage(found),
          () => {},
        );
    load();
    // A book may be being read ahead meanwhile.
    const timer = window.setInterval(load, 20_000);
    return () => {
      alive = false;
      window.clearInterval(timer);
    };
  }, [about]);
  const plan = about.plan ?? "unknown";
  const month = usage?.month ?? set.spent;
  const page = SERVICE_PAGES[set.provider];
  const account = usage?.account;
  const limited = set.month_limit !== null && set.month_limit > 0 && (plan === "paid" || plan === "unknown");
  const earlier = usage?.months.filter((each) => each.month !== set.spent.month) ?? [];
  return (
    <>
      <div className="row" role="group" aria-label="Plan">
        <div className="label">
          {PLANS[plan]}
          <small>{aboutPlan(plan, set.provider)}</small>
        </div>
      </div>
      <div className="row" role="group" aria-label="Used this month">
        <div className="label">
          This month: {amount(month)}
          <small>{monthLine(plan, month, set.month_limit)}.</small>
          {limited && <progress className="align-progress" max={set.month_limit!} value={Math.min(month.cost, set.month_limit!)} aria-label="Spent of the month's limit" />}
          {usage && (
            <dl className="ai-usage">
              <div>
                <dt>Today</dt>
                <dd>{amount(usage.today)}</dd>
              </div>
              {usage.by.map((each) => (
                <div key={each.what}>
                  <dt>{WHAT[each.what] ?? each.what}</dt>
                  <dd>
                    {amount(each)}
                    {each.cost > 0 && ` · ${dollars(each.cost)}`}
                  </dd>
                </div>
              ))}
            </dl>
          )}
          {account && (
            <small>
              OpenRouter says of this key: {money(account.used_month)} this month, {money(account.used_today)} today
              {account.left !== null && account.limit !== null ? `, ${money(account.left)} left of its limit of ${money(account.limit)}` : ", and no limit of its own"}.
              {plan === "free" && account.free_limit !== null && ` Free requests today: ${account.free_used ?? 0} of ${account.free_limit}.`}
            </small>
          )}
          {earlier.length > 0 && (
            <details className="ai-months">
              <summary>Earlier months</summary>
              <dl className="ai-usage">
                {earlier.map((each) => (
                  <div key={each.month}>
                    <dt>{new Date(`${each.month}-15T00:00:00Z`).toLocaleDateString("en-GB", { month: "long", year: "numeric" })}</dt>
                    <dd>
                      {amount(each)} · {each.cost > 0 ? dollars(each.cost) : "nothing charged"}
                    </dd>
                  </div>
                ))}
              </dl>
            </details>
          )}
          <small>
            Counted by Burrow, for what it asked itself. A day begins at midnight UTC.
            {page && (
              <>
                {" "}
                The bill, and anything else that uses the key:{" "}
                <a href={page.url} target="_blank" rel="noreferrer">
                  {page.label}
                </a>
                .
              </>
            )}
          </small>
        </div>
      </div>
    </>
  );
}

const money = (amount: number) => `$${amount.toFixed(2)}`;

function SetUp({ set, plan: planNow, onDone }: { set: AiAbout["settings"]; plan: AiAbout["plan"]; onDone: (found?: AiAbout) => void }) {
  const [provider, setProvider] = useState<AiProvider>(set?.provider ?? "google");
  const [address, setAddress] = useState(set?.base_url ?? "");
  const [key, setKey] = useState("");
  const [models, setModels] = useState<AiModel[] | null>(null);
  const [looking, setLooking] = useState(false);
  const [model, setModel] = useState(set?.model ?? "");
  const [priceIn, setPriceIn] = useState(set?.price_in?.toString() ?? "");
  const [priceOut, setPriceOut] = useState(set?.price_out?.toString() ?? "");
  const [limit, setLimit] = useState(set?.month_limit?.toString() ?? "");
  const [everyone, setEveryone] = useState(set?.everyone ?? true);
  const [plan, setPlan] = useState<"free" | "paid" | "">(planNow === "free" || planNow === "paid" ? planNow : "");
  const [busy, setBusy] = useState<"test" | "save" | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [tested, setTested] = useState<AiTest | null>(null);
  const choice = CHOICES.find((each) => each.id === provider)!;
  const stored = set?.provider === provider && set.has_key && (!choice.address || (set.base_url ?? "") === address.trim());
  // Nothing is charged, so there is nothing to price or to limit.
  const isFree = choice.home === true || (choice.plans === true && plan === "free");
  const ready = choice.address ? address.trim() !== "" : key.trim() !== "" || stored;

  const draft = (): AiDraft => ({
    provider,
    base_url: choice.address ? address.trim() : null,
    // Left out, the server uses the key it has.
    api_key: key.trim() || !stored ? key.trim() : undefined,
    model: model.trim(),
    price_in: choice.home ? 0 : number(priceIn),
    price_out: choice.home ? 0 : number(priceOut),
    month_limit: isFree ? null : number(limit),
    everyone,
    plan: choice.plans && plan ? plan : undefined,
  });

  const choose = (id: string, list = models) => {
    setModel(id);
    setTested(null);
    const found = list?.find((each) => each.id === id);
    setPriceIn(found?.price_in?.toString() ?? "");
    setPriceOut(found?.price_out?.toString() ?? "");
  };

  // The models show by themselves once there is a key or an address to ask with.
  const modelNow = useRef(model);
  modelNow.current = model;
  useEffect(() => {
    setModels(null);
    setProblem(null);
    setTested(null);
    if (!ready) return;
    const stop = new AbortController();
    const timer = window.setTimeout(() => {
      setLooking(true);
      getApi()
        .aiModels(draft(), stop.signal)
        .then(
          ({ models: found }) => {
            setModels(found);
            if (!found.some((each) => each.id === modelNow.current)) choose((found.find((each) => each.recommended) ?? found[0])?.id ?? "", found);
          },
          (error) => stop.signal.aborted || setProblem(messageOf(error)),
        )
        .finally(() => stop.signal.aborted || setLooking(false));
    }, 600);
    return () => {
      window.clearTimeout(timer);
      stop.abort();
      setLooking(false);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [provider, key, address, ready]);

  const run = (what: "test" | "save") => {
    setProblem(null);
    setTested(null);
    const { price_in, price_out, month_limit } = draft();
    // What cannot be read must not quietly turn into "no limit".
    if ([price_in, price_out, month_limit].some((each) => each !== null && !Number.isFinite(each))) {
      setProblem("Write prices and the limit as plain numbers, such as 5 or 0.25.");
      return;
    }
    if (what === "save" && choice.plans && !plan) {
      setProblem("Choose the plan the key is on, so that what is shown as spent is right.");
      return;
    }
    setBusy(what);
    const work = what === "test" ? getApi().testAi(draft()).then(setTested) : getApi().setAi(draft()).then(onDone);
    work.catch((error) => setProblem(messageOf(error))).finally(() => setBusy(null));
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    run("save");
  };
  const priced = priceIn.trim() !== "" && priceOut.trim() !== "";

  return (
    <form className="row ai-setup" onSubmit={submit}>
      <label className="field">
        <span>Service</span>
        <select
          className="input"
          aria-label="Service"
          value={provider}
          onChange={(event) => {
            const next = event.target.value as AiProvider;
            setProvider(next);
            setKey("");
            setAddress(next === set?.provider ? (set.base_url ?? "") : "");
            setModel(next === set?.provider ? set.model : "");
            setPlan("");
          }}
        >
          {CHOICES.map((each) => (
            <option key={each.id} value={each.id}>
              {each.title}
            </option>
          ))}
        </select>
        <small>{choice.about}</small>
      </label>
      {choice.address && (
        <label className="field">
          <span>Address</span>
          <input className="input" value={address} placeholder={choice.address} autoCapitalize="none" spellCheck={false} onChange={(event) => setAddress(event.target.value)} />
          <small>As the Burrow server reaches it, so not “localhost” when that runs in Docker.</small>
        </label>
      )}
      {!choice.home && (
        <label className="field">
          <span>Key</span>
          <input
            className="input"
            type="password"
            autoComplete="off"
            value={key}
            placeholder={stored ? "The key you gave before" : choice.address ? "If it needs one" : "Paste it here"}
            onChange={(event) => setKey(event.target.value)}
          />
          <small>
            {choice.keys && (
              <a href={choice.keys.url} target="_blank" rel="noreferrer">
                {choice.keys.label}
              </a>
            )}
            {choice.keys && ". "}Kept on your server and never shown again.
          </small>
        </label>
      )}
      {choice.plans && (
        <label className="field">
          <span>Plan the key is on</span>
          <select className="input" aria-label="Plan the key is on" value={plan} onChange={(event) => setPlan(event.target.value as typeof plan)}>
            <option value="" disabled>
              Choose
            </option>
            <option value="free">Free plan</option>
            <option value="paid">Paid plan, with billing set up</option>
          </select>
          <small>
            Google does not tell Burrow which it is. If you never set up billing there, it is the free one.{" "}
            <a href="https://aistudio.google.com/projects" target="_blank" rel="noreferrer">
              Look it up at Google
            </a>
            .
          </small>
        </label>
      )}
      <label className="field">
        <span>Model</span>
        {models && models.length > 0 ? (
          <select className="input" aria-label="Model" value={model} onChange={(event) => choose(event.target.value)}>
            {models.some((each) => each.recommended) && (
              <optgroup label="Good for this, and cheap">
                {models.filter((each) => each.recommended).map((each) => <ModelOption key={each.id} model={each} />)}
              </optgroup>
            )}
            <optgroup label="All">
              {models.filter((each) => !each.recommended).map((each) => <ModelOption key={each.id} model={each} />)}
            </optgroup>
          </select>
        ) : (
          <input className="input" aria-label="Model" value={model} placeholder={looking ? "Looking…" : "Shows once the rest is filled in"} onChange={(event) => setModel(event.target.value)} />
        )}
      </label>
      {!isFree && provider !== "openrouter" && (
        <div className="ai-prices">
          <label className="field">
            <span>$ per million tokens in</span>
            <input className="input" inputMode="decimal" value={priceIn} onChange={(event) => setPriceIn(event.target.value)} />
          </label>
          <label className="field">
            <span>$ per million tokens out</span>
            <input className="input" inputMode="decimal" value={priceOut} onChange={(event) => setPriceOut(event.target.value)} />
          </label>
        </div>
      )}
      {!isFree && (
        <label className="field">
          <span>Most to spend in a month, in dollars</span>
          <input className="input" inputMode="decimal" value={limit} placeholder="No limit" onChange={(event) => setLimit(event.target.value)} />
          <small>
            {provider === "openrouter" || priced
              ? "Counted by Burrow from the price of the model. A novel costs a few cents to prepare with the models suggested here."
              : "A limit needs the two prices above, to count with."}
          </small>
        </label>
      )}
      <label className="toggle-row">
        <input type="checkbox" checked={everyone} onChange={(event) => setEveryone(event.target.checked)} />
        <span>
          Everyone here may use it
          <small>Off, only administrators can prepare books and ask questions.</small>
        </span>
      </label>
      {problem && (
        <div className="notice" role="alert">
          {problem}
        </div>
      )}
      {tested && (
        <div className="notice good" role="status">
          It works: {tested.summary} ({tested.names.join(", ")}; {(tested.ms / 1000).toFixed(1)} s{tested.used ? `; ${usedLine(tested.used)}` : ""})
        </div>
      )}
      <div className="row-buttons">
        <button type="button" className="button small" onClick={() => onDone()}>
          Cancel
        </button>
        <button type="button" className="button small" disabled={!ready || !model || busy !== null} onClick={() => run("test")}>
          {busy === "test" ? "Testing…" : "Test"}
        </button>
        <button className="button small primary" disabled={!ready || !model || busy !== null}>
          Save
        </button>
      </div>
    </form>
  );
}

function ModelOption({ model }: { model: AiModel }) {
  const price = model.price_in && model.price_out ? ` · $${model.price_in} / $${model.price_out}` : "";
  return (
    <option value={model.id}>
      {model.name}
      {price}
    </option>
  );
}

/** " · 63 requests · 250k tokens · $0.05" */
function tookOf(book: AiBook): string {
  if (!book.requests) return book.cost > 0 ? ` · ${dollars(book.cost)}` : "";
  return ` · ${amount({ requests: book.requests, tokens_in: book.tokens_in ?? 0, tokens_out: book.tokens_out ?? 0 })} · ${charged(book.plan, book.cost)}`;
}

/** The books read ahead, or waiting for it. */
function Books() {
  const [books, setBooks] = useState<(AiBook & { title?: string })[]>([]);
  const load = () =>
    getApi()
      .aiBooks()
      .then(
        (found) => setBooks(found.books),
        () => {},
      );
  useEffect(() => void load(), []);
  const busy = books.some((book) => book.state === "queued" || book.state === "running");
  useEffect(() => {
    if (!busy) return;
    const timer = window.setInterval(() => void load(), 5000);
    return () => window.clearInterval(timer);
  }, [busy]);
  if (books.length === 0) {
    return (
      <div className="row">
        <div className="label">
          No book has been prepared yet
          <small>Open a book in the library and press Prepare. The server reads it once, and everybody has the people and the story.</small>
        </div>
      </div>
    );
  }
  return (
    <>
      {books.map((book) => (
        <div className="row" key={book.edition_id}>
          <div className="label">
            {book.title || "A book"}
            <small>
              {book.state === "done"
                ? `Ready${tookOf(book)}`
                : book.state === "failed"
                  ? `Stopped: ${book.problem ?? "something went wrong"}`
                  : book.problem
                    ? `Waiting: ${book.problem}`
                    : book.state === "queued" && book.done === 0
                      ? "Waiting for its turn"
                      : `Reading ahead, ${book.done} of ${book.total} parts${tookOf(book)}`}
            </small>
            {(book.state === "running" || book.state === "queued") && <progress className="align-progress" max={Math.max(1, book.total)} value={book.done} aria-label={`Reading ahead: ${book.title}`} />}
          </div>
        </div>
      ))}
    </>
  );
}
