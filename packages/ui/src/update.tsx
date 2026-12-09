import { RiDownloadLine, RiRefreshLine } from "@remixicon/react";
import { useEffect, useState } from "react";
import { Button } from "@/components/base/buttons/button";
import type { Bridge, UpdateState } from "./rpc.ts";

/** The desktop app's update state (always "idle" in hosts without in-app updates). */
export function useUpdate(bridge: Bridge): UpdateState {
  const [u, setU] = useState<UpdateState>({ state: "idle" });
  useEffect(() => {
    bridge.update?.on(setU);
    void bridge.update?.get().then(setU);
  }, [bridge]);
  return u;
}

/** One line about the update plus its next action. `quiet` hides the "up to date" and idle states (the sidebar card). */
export function UpdateCard({ bridge, u, quiet }: { bridge: Bridge; u: UpdateState; quiet?: boolean }) {
  const api = bridge.update;
  if (!api || u.state === "unavailable") return null;
  const text: Record<string, string> = {
    idle: "", checking: "Checking for updates…", uptodate: "Anvil is up to date.",
    available: `Version ${"version" in u ? u.version : ""} is available.`,
    downloading: `Downloading ${"version" in u ? u.version : ""}… ${"percent" in u ? u.percent : 0}%`,
    ready: `Version ${"version" in u ? u.version : ""} is ready.`,
    error: `Update failed: ${"message" in u ? u.message : ""}`,
  };
  if (quiet && (u.state === "idle" || u.state === "uptodate" || u.state === "checking")) return null;
  return (
    <div role="status" aria-label="Update" className="flex flex-col gap-2 rounded-2xl border border-border-button-default p-3 text-body-2-regular">
      <span className="wrap-anywhere">{text[u.state]}</span>
      {u.state === "available" && <Button size="small" variant="primary" leadingIcon={RiDownloadLine} onClick={() => void api.download()}>Update</Button>}
      {u.state === "ready" && <Button size="small" variant="primary" leadingIcon={RiRefreshLine} onClick={() => void api.install()}>Restart to update</Button>}
      {u.state === "error" && <Button size="small" variant="secondary" onClick={() => void api.openRelease()}>Open download page</Button>}
      {!quiet && (u.state === "idle" || u.state === "uptodate" || u.state === "error") && (
        <Button size="small" variant="secondary" onClick={() => void api.check()}>Check for updates</Button>
      )}
    </div>
  );
}
