// Renderer access to the preload bridge. Thin typed wrapper over `window.nerve`.
//
// In the standalone client the preload exposes `window.nerve`; when the bridge
// is not present (e.g. a plain browser preview, or a host window that has not
// injected it) these calls degrade to a rejected invoke / no-op subscription
// instead of throwing on `undefined`, so the studio home page still renders.

import type {
  DesktopEvent,
  InvokeMethod,
  InvokeParams,
  InvokeResult,
} from "../shared/desktop-messages";
import type { NerveBridge } from "../preload/api";

function bridge(): NerveBridge | null {
  return typeof window !== "undefined" && window.nerve ? window.nerve : null;
}

export function invoke<M extends InvokeMethod>(
  method: M,
  params: InvokeParams<M>,
): Promise<InvokeResult<M>> {
  const b = bridge();
  if (!b) return Promise.reject(new Error("desktop bridge unavailable"));
  return b.invoke(method, params);
}

export function onDesktopEvent(handler: (ev: DesktopEvent) => void): () => void {
  const b = bridge();
  if (!b) return () => {};
  return b.onDesktopEvent(handler);
}

export function platform(): string {
  return bridge()?.platform ?? "darwin";
}
