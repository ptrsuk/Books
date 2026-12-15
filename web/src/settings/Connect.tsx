import { useEffect, useState } from "react";
import type { ServerInfo } from "../api/types";
import { getApi, useSession } from "../session";
import { showToast } from "../ui/toasts";

/** Copies text, also on plain HTTP where the clipboard API is not offered. */
export async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fall through to the older way.
  }
  const box = document.createElement("textarea");
  box.value = text;
  box.setAttribute("readonly", "");
  box.style.cssText = "position:fixed;opacity:0;top:0;left:0";
  document.body.append(box);
  box.select();
  let done = false;
  try {
    done = document.execCommand("copy");
  } catch {
    done = false;
  }
  box.remove();
  return done;
}

function Address({ label, url, hint }: { label: string; url: string; hint: string }) {
  return (
    <div className="row">
      <div className="label">
        {label}
        <code className="address">{url}</code>
        <small>{hint}</small>
      </div>
      <button
        className="button small"
        aria-label={`Copy the ${label} address`}
        onClick={() =>
          void copyText(url).then((done) =>
            showToast(done ? { title: "Copied", detail: url } : { title: "It could not be copied", detail: "Select the address and copy it by hand." }),
          )
        }
      >
        Copy
      </button>
    </div>
  );
}

/** Addresses to give an e-reader or another reading app, where the server offers them. */
export function ConnectCard() {
  const session = useSession()!;
  const [info, setInfo] = useState<ServerInfo | null>(null);
  useEffect(() => {
    let alive = true;
    getApi()
      .info()
      .then((found) => alive && setInfo(found))
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, []);
  if (!info) return null;
  const admin = session.user.is_admin;
  // Someone who cannot turn these on is not shown what is missing.
  if (!info.opds && !info.kosync && !admin) return null;
  return (
    <section className="card" aria-label="E-readers and other apps">
      <h3>E-readers and other apps</h3>
      {info.opds && (
        <Address
          label="OPDS catalogue"
          url={`${session.serverUrl}/opds`}
          hint="For KOReader, Kobo, Moon+ Reader and other apps that browse OPDS. Sign in there with your user name and password. Books and PDFs only."
        />
      )}
      {info.kosync && (
        <Address
          label="KOReader progress sync"
          url={`${session.serverUrl}/kosync`}
          hint="In KOReader: Tools, Progress sync, Custom sync server. Then log in with your user name and password; registering from the e-reader is not possible."
        />
      )}
      {admin && (!info.opds || !info.kosync) && (
        <div className="row">
          <div className="label">
            {!info.opds && !info.kosync ? "Not turned on" : !info.opds ? "The OPDS catalogue is off" : "KOReader progress sync is off"}
            <small>
              Set {[!info.opds && "OPDS_ENABLED=true", !info.kosync && "KOSYNC_ENABLED=true"].filter(Boolean).join(" and ")} for the
              server and start it again.
            </small>
          </div>
        </div>
      )}
    </section>
  );
}
