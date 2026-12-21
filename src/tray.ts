import { randomUUID } from "node:crypto";
import type { Driver, WindowTarget } from "./session.ts";
import type { MachineHost } from "./machine-host.ts";

export interface TrayButton extends WindowTarget {
  surface: "taskbar" | "overflow";
  name: string;
  automation_id: string;
  runtime_id: string;
}
type Item = { ref: string; name: string; surface: TrayButton["surface"] };
export type TrayReceipt = { status: "listed" | "delivered" | "refused" | "unknown"; text: string; items?: Item[] };
const refused = (text: string): TrayReceipt => ({ status: "refused", text });

/** Single-use UIA refs scoped to one session/list. The Explorer HWND is not an app input address. */
export class TrayController {
  private readonly refs = new Map<string, { button: TrayButton; identity: string }>();
  clear(): void { this.refs.clear(); }

  async run(driver: Driver, host: Pick<MachineHost, "trayList" | "trayInvoke"> | undefined,
    allowed: () => boolean, claims: Set<number>, ref?: string, signal?: AbortSignal): Promise<TrayReceipt> {
    const selected = ref === undefined ? undefined : this.refs.get(ref);
    this.clear();
    const permitted = () => allowed() && !signal?.aborted;
    if (!host || !permitted() || !driver.windowClaims || driver.windowLifetime === false)
      return refused("Tray access requires local Windows in YOLO mode with window claims, and a live request.");
    let dispatched = false;
    try {
      if (ref === undefined) {
        const buttons = await host.trayList(signal);
        const markers = new Map<number, string>();
        const items: Item[] = [];
        const pending = new Map<string, { button: TrayButton; identity: string }>();
        for (const button of buttons) {
          if (!permitted()) return refused("Tray discovery cancelled or revoked.");
          const { pid, window_id, name, surface } = button;
          let identity = markers.get(window_id);
          if (!identity) {
            const marker = await driver.identity({ pid, window_id }, true, signal);
            if (typeof marker !== "string" || !marker) return refused("Cannot establish tray window identity.");
            markers.set(window_id, identity = marker);
          }
          const id = randomUUID();
          pending.set(id, { button, identity });
          items.push({ ref: id, surface, name });
        }
        if (!permitted()) return refused("Tray discovery cancelled or revoked.");
        for (const [key, item] of pending) this.refs.set(key, item);
        return { status: "listed", items, text: items.length ? items.map(item => `${item.surface} | ${item.ref} | ${JSON.stringify(item.name)}`).join("\n")
          : "No supported visible notification buttons. Hidden icons are not enumerated until overflow is open." };
      }
      if (!selected) return refused("Missing or stale tray ref. List again.");
      const { button, identity } = selected;
      const { pid, window_id } = button;
      if (await driver.identity({ pid, window_id }, false, signal) !== identity || !permitted())
        return refused("Tray changed, access revoked or cancelled. List again.");
      // The native driver enforces human stop and competing claims. Never fall back to global input.
      const alreadyHeld = claims.has(window_id);
      const claim = await driver.call("claim_window", { pid, window_id, holder: driver.holder?.() ?? "Pi tray action" }, signal);
      if (claim.isError || claim.structuredContent?.status !== "claimed")
        return refused(claim.structuredContent?.code === "human_stop" ? "human_stop: tray action stopped." : "Could not claim the tray. Nothing sent.");
      claims.add(window_id);
      try {
        if (!permitted()) return refused("Tray action cancelled or revoked.");
        dispatched = true;
        const invoked = await host.trayInvoke(button, identity, signal);
        if (invoked === false) return refused("Tray button changed or is unavailable. List again.");
        if (invoked !== true || !permitted()) throw Error("Unconfirmed tray action");
        return { status: "delivered", text: "UI Automation invocation returned. List the tray again or discover the popup to verify; do not repeat blindly." };
      } finally {
        if (!alreadyHeld) {
          const released = await driver.call("release_window", { window_id }).catch(() => undefined);
          if (released && !released.isError) claims.delete(window_id);
        }
      }
    } catch {
      this.clear();
      return dispatched ? { status: "unknown", text: "Tray invocation unconfirmed. Inspect before deciding; do not replay." }
        : refused("Tray unavailable or cancelled. No invocation attempted.");
    }
  }
}
