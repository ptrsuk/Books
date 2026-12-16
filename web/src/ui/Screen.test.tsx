// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Screen } from "./Screen";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let box: HTMLDivElement;
let root: Root;
let broken = true;

function Faulty({ error }: { error: Error }): never | string {
  if (broken) throw error;
  return "Mended";
}

beforeEach(() => {
  broken = true;
  box = document.createElement("div");
  document.body.append(box);
  root = createRoot(box);
  // React reports what a boundary caught; the tests cause it on purpose.
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  act(() => root.unmount());
  box.remove();
  vi.restoreAllMocks();
});

describe("Screen", () => {
  it("shows what is inside when nothing is wrong", () => {
    act(() => root.render(<Screen>All well</Screen>));
    expect(box.textContent).toBe("All well");
  });

  it("explains a fault in the screen, keeps the rest of the page, and tries again", () => {
    act(() =>
      root.render(
        <>
          <p>Around it</p>
          <Screen>
            <Faulty error={new TypeError("x is undefined")} />
          </Screen>
        </>,
      ),
    );
    expect(box.textContent).toContain("Around it");
    expect(box.textContent).toContain("Something went wrong on this screen");
    broken = false;
    act(() => [...box.querySelectorAll("button")].find((button) => button.textContent === "Try again")!.click());
    expect(box.textContent).toContain("Mended");
  });

  it("says so when the screen's code could not be fetched", () => {
    act(() =>
      root.render(
        <Screen>
          <Faulty error={new TypeError("Failed to fetch dynamically imported module: http://nas/assets/Stats-abc.js")} />
        </Screen>,
      ),
    );
    expect(box.textContent).toContain("This screen could not be loaded");
  });

  it("lets a broken extra simply go away", () => {
    act(() =>
      root.render(
        <>
          <p>The screen</p>
          <Screen kind="quiet">
            <Faulty error={new Error("toast trouble")} />
          </Screen>
        </>,
      ),
    );
    expect(box.textContent).toBe("The screen");
  });
});
