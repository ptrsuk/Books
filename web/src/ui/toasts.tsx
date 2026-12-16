import { Store, useStore } from "../store";

export interface Toast {
  id: number;
  title: string;
  detail?: string;
  /** A button on the toast, such as "Jump". */
  action?: { label: string; run: () => void };
  /** Shown beside the action to turn the offer down. */
  dismissLabel?: string;
  /** Called when the offer is turned down by its button (not when it times out). */
  onDismiss?: () => void;
}

const toasts = new Store<Toast[]>([]);
let nextId = 1;

export function dismissToast(id: number) {
  toasts.set((list) => list.filter((toast) => toast.id !== id));
}

/** Shows a toast. Ones without an action go away by themselves. */
export function showToast(toast: Omit<Toast, "id">, options: { key?: string; seconds?: number } = {}): number {
  const id = nextId++;
  toasts.set((list) => [...list.filter((t) => !options.key || keys.get(t.id) !== options.key), { ...toast, id }]);
  if (options.key) keys.set(id, options.key);
  const seconds = options.seconds ?? (toast.action ? 20 : 4);
  window.setTimeout(() => dismissToast(id), seconds * 1000);
  return id;
}

/** Toasts that replace each other, such as repeated offers for the same book. */
const keys = new Map<number, string>();

export function dismissToastsWithKey(key: string) {
  toasts.set((list) => list.filter((toast) => keys.get(toast.id) !== key));
}

export function Toasts() {
  const list = useStore(toasts);
  return (
    <div className="toasts" role="status" aria-live="polite">
      {list.map((toast) => (
        <div key={toast.id} className="toast glass">
          <p>
            {toast.title}
            {toast.detail && <small>{toast.detail}</small>}
          </p>
          {toast.action && (
            <>
              <button
                className="button small"
                onClick={() => {
                  toast.onDismiss?.();
                  dismissToast(toast.id);
                }}
              >
                {toast.dismissLabel ?? "Dismiss"}
              </button>
              <button
                className="button small primary"
                onClick={() => {
                  toast.action!.run();
                  dismissToast(toast.id);
                }}
              >
                {toast.action.label}
              </button>
            </>
          )}
        </div>
      ))}
    </div>
  );
}
