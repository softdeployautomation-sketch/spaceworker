import "server-only";

/**
 * Thin localhost client for the standalone browser subsystem
 * (`spaceworker-browser.service`, see browser-server/server.ts). The interactive
 * Chrome/Neko processes NEVER run inside the Next.js process — PLAN.md §197 hard
 * requirement — so the app talks to the subsystem over HTTPS-free localhost with
 * the BROWSER_SERVER_TOKEN bearer secret. If the subsystem isn't running (e.g.
 * local dev), every call degrades to a clear "runtime unavailable" error.
 */

const BASE_URL = process.env.BROWSER_SERVER_URL ?? "http://127.0.0.1:3401";
const TOKEN = process.env.BROWSER_SERVER_TOKEN ?? "";

export interface RuntimeSession {
  sessionId: string;
  userId: string;
  pid: number | null;
  containerName: string | null;
  port: number | null;
  status: string;
  nekoPassword: string | null;
}

export type RuntimeResult =
  | { ok: true; data?: unknown; error?: undefined }
  | { ok: false; error: string };

export function browserRuntimeAvailable(): boolean {
  return TOKEN.trim().length > 0;
}

async function call(path: string, body?: unknown): Promise<RuntimeResult> {
  if (!TOKEN.trim()) {
    return { ok: false, error: "Browser runtime not configured (BROWSER_SERVER_TOKEN unset)" };
  }
  try {
    const res = await fetch(`${BASE_URL}${path}`, {
      method: body === undefined ? "GET" : "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${TOKEN}`,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      // Subsystem launch can be slow (docker pull first time) — be generous.
      signal: AbortSignal.timeout(120_000),
    });
    const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (!res.ok) {
      return { ok: false, error: String(data.error ?? `Runtime error ${res.status}`) };
    }
    return { ok: true, data };
  } catch (e) {
    return {
      ok: false,
      error: `Browser runtime unreachable: ${e instanceof Error ? e.message : "unknown"}`,
    };
  }
}

export const browserRuntime = {
  start(input: {
    sessionId: string;
    userId: string;
    profileDir: string;
    proxyServerValue: string;
    /**
     * TASK_119A A4 — the session needs a CDP endpoint (a `live` clone injects
     * its captured cookies through it). Opt-in and defaulted OFF; when set,
     * browser-server launches on a non-default user-data-dir, starts the
     * in-container forwarder and publishes it on HOST loopback, returning the
     * port as `data.cdpPort`.
     */
    cdp?: boolean;
    /**
     * TASK_117's launch blockers for a hosted clone session: drops `--bwsi`
     * (browse-without-sign-in) and names the container's own password store.
     * Opt-in and defaulted OFF, so the private browser is untouched.
     */
    cloneMode?: boolean;
    /**
     * TASK_135 §3 — the pinned build to run, when the launch resolved one
     * (lib/clone-browser-pin.ts). browser-server installs it into its own
     * per-version cache and mounts it read-only; a build it cannot deliver is a
     * NAMED 409 (`pinned_browser_unavailable: ...`) with no container started,
     * so the caller falls back deliberately and records why.
     */
    pinnedBrowser?: { fullVersion: string; downloadUrl: string } | null;
    /**
     * TASK_135 §5 — reopen the previous session's tabs. Only ever set once the
     * app has actually staged the restored state files: the flag without files
     * is a claim the record could not support.
     */
    restoreLastSession?: boolean;
    /**
     * TASK_135 §4 — source-device identity for the clone's user agent and UI
     * language. Values are validated on the browser-server side (they end up on
     * a shell command line there); a value it refuses fails the launch rather
     * than being used.
     */
    userAgent?: string | null;
    lang?: string | null;
  }): Promise<RuntimeResult> {
    return call("/sessions/start", input);
  },
  /**
   * TASK_135 §3 — installs (or finds, in the per-version cache) the pinned build
   * WITHOUT starting a session, so the caller can order things correctly:
   * download the browser, then materialise the restored profile, then launch.
   *
   * The launch path calls this FIRST and only writes profile state after it
   * succeeds. A refusal here is a named code (`pinned_build_*`), which the caller
   * records while continuing with a cookie-only session on the image's own
   * Chromium — never with the user's files staged for the wrong build.
   */
  ensurePinned(input: { fullVersion: string; downloadUrl: string }): Promise<RuntimeResult> {
    return call("/pinned/ensure", { pinnedBrowser: input });
  },
  /**
   * TASK_118 B8-2 — what a device's relay-install flow should dial, without
   * ever exposing the raw ingress secret to this app's own .env (see
   * RELAY_INGRESS_PUBLIC_HOST's comment in browser-server/server.ts).
   */
  relayTunnelConfig(): Promise<RuntimeResult> {
    return call("/relay/tunnel-config");
  },
  /**
   * TASK_118 B8-2 — opens the dedicated, unauthenticated local proxy port a
   * hosted clone's Chromium points --proxy-server at (relay-ingress.ts's
   * openDeviceListener). Idempotent per sessionId.
   */
  openRelayDeviceListener(input: { deviceKey: string; sessionId: string }): Promise<RuntimeResult> {
    return call("/relay/device-listener", input);
  },
  /** TASK_118 B8-2 — the fail-closed pre-check (see hasControl's own comment). */
  relayControlStatus(deviceKey: string): Promise<RuntimeResult> {
    return call(`/relay/control-status?deviceKey=${encodeURIComponent(deviceKey)}`);
  },
  /** Clipboard bridge — read the session container's X clipboard. */
  getClipboard(sessionId: string): Promise<RuntimeResult> {
    return call(`/sessions/clipboard?sessionId=${encodeURIComponent(sessionId)}`);
  },
  /** Clipboard bridge — write text to the container's X clipboard (paste=true also sends Ctrl+V). */
  setClipboard(input: { sessionId: string; text: string; paste?: boolean }): Promise<RuntimeResult> {
    return call("/sessions/clipboard", input);
  },
  stop(sessionId: string): Promise<RuntimeResult> {
    return call("/sessions/stop", { sessionId });
  },
  restart(input: {
    sessionId: string;
    profileDir: string;
    proxyServerValue: string;
  }): Promise<RuntimeResult> {
    return call("/sessions/restart", input);
  },
  kill(sessionId: string): Promise<RuntimeResult> {
    return call("/sessions/kill", { sessionId });
  },
  list(): Promise<RuntimeResult> {
    return call("/sessions");
  },
};