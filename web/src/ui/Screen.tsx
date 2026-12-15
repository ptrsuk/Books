import { Component, Suspense, type ReactNode } from "react";
import { goBack } from "../router";

const loading = (
  <div className="centered">
    <div className="spinner" role="progressbar" aria-label="Loading" />
  </div>
);

/**
 * A screen whose code loads on first use. Shows a spinner meanwhile, and says
 * so when the code cannot be fetched (offline, on a server without the
 * offline copy) instead of leaving an empty page.
 */
export class Screen extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  render() {
    if (this.state.failed) {
      return (
        <div className="centered">
          <div className="stack">
            <h2>This screen could not be loaded</h2>
            <p>The server cannot be reached. Try again when it can.</p>
            <button className="button primary" onClick={() => window.location.reload()}>
              Try again
            </button>
            <button className="button" onClick={goBack}>
              Back to the library
            </button>
          </div>
        </div>
      );
    }
    return <Suspense fallback={loading}>{this.props.children}</Suspense>;
  }
}
