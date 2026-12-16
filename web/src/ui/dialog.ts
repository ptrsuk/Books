import { useEffect, useRef } from "react";

const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), summary, [tabindex]:not([tabindex="-1"])';

/** What Tab can reach inside `box`, in order. */
export function focusable(box: HTMLElement): HTMLElement[] {
  return [...box.querySelectorAll<HTMLElement>(FOCUSABLE)].filter(
    (each) => !each.closest("[inert], [hidden]") && each.getClientRects().length > 0,
  );
}

/**
 * Keyboard manners for a panel shown over the page: focus moves into it when
 * it opens, Tab stays inside it, and focus goes back to where it was when the
 * panel closes. Give the returned ref to the panel.
 */
export function useDialogFocus<T extends HTMLElement>() {
  const box = useRef<T>(null);
  // Noted while the panel is being drawn: a field in it that takes the focus
  // by itself has already taken it by the time the effect below runs.
  const opener = useRef<HTMLElement | null | undefined>(undefined);
  if (opener.current === undefined) opener.current = document.activeElement as HTMLElement | null;
  useEffect(() => {
    const panel = box.current;
    if (!panel) return;
    const before = opener.current;
    if (!panel.contains(document.activeElement)) {
      if (!panel.hasAttribute("tabindex")) panel.tabIndex = -1;
      panel.focus({ preventScroll: true });
    }
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Tab") return;
      const stops = focusable(panel);
      if (stops.length === 0) {
        event.preventDefault();
        return;
      }
      const first = stops[0]!;
      const last = stops[stops.length - 1]!;
      const at = document.activeElement;
      if (!panel.contains(at) || at === panel) {
        event.preventDefault();
        (event.shiftKey ? last : first).focus();
      } else if (event.shiftKey && at === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && at === last) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("keydown", onKey, true);
      // Only where the page still shows what had the focus.
      if (before?.isConnected) before.focus({ preventScroll: true });
    };
  }, []);
  return box;
}
