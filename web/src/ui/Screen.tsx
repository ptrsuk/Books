import { Component, Suspense, type ErrorInfo, type ReactNode } from "react";

const loading = (
  <div className="centered">
    <div className="spinner" role="progressbar" aria-label="Loading" />
  </div>
);

/** A failed fetch of a screen's own code, as each browser words it. */
const isLoadFailure = (error: unknown) =>
  /dynamically imported module|Importing a module script failed|error loading dynamically imported|Unable to preload CSS|ChunkLoadError/i.test(
    error instanceof Error ? error.message : String(error),
  );

interface Props {
  children: ReactNode;
  /**
   * "screen" (the default) explains and offers a way on. "quiet" is for the
   * extras around a screen (the small player, toasts): if one breaks it goes
   * away and the screen stays.
   */
  kind?: "screen" | "quiet";
}

/**
 * Keeps a fault in one screen from blanking the whole app, and waits for
 * screens whose code loads on first use. Two things can go wrong: the code
 * cannot be fetched (offline, on an address with no offline copy), or the
 * screen itself throws. Either way the reader is told and can go on.
 */
export class Screen extends Component<Props, { failure: "load" | "fault" | null }> {
  state: { failure: "load" | "fault" | null } = { failure: null };

  static getDerivedStateFromError(error: unknown) {
    return { failure: isLoadFailure(error) ? ("load" as const) : ("fault" as const) };
  }

  componentDidCatch(error: unknown, info: ErrorInfo) {
    console.error("A screen failed:", error, info.componentStack);
  }

  render() {
    const { failure } = this.state;
    if (!failure) return <Suspense fallback={this.props.kind === "quiet" ? null : loading}>{this.props.children}</Suspense>;
    if (this.props.kind === "quiet") return null;
    return (
      <div className="centered" role="alert">
        <div className="stack">
          <h2>{failure === "load" ? "This screen could not be loaded" : "Something went wrong on this screen"}</h2>
          <p>
            {failure === "load"
              ? "The server cannot be reached. Try again when it can."
              : "Your books, your place in them and your notes are safe. Trying again usually clears it."}
          </p>
          <button
            className="button primary"
            onClick={() => (failure === "load" ? window.location.reload() : this.setState({ failure: null }))}
          >
            Try again
          </button>
          {/* Plain navigation, not the router: whatever broke may be what the router shows. */}
          <button
            className="button"
            onClick={() => {
              window.location.hash = "#/";
              window.location.reload();
            }}
          >
            Back to the library
          </button>
        </div>
      </div>
    );
  }
}
