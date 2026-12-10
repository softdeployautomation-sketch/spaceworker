/**
 * SpaceWorker interactive-browser subsystem (Task 7, Phase 1).
 *
 * A SEPARATE process from the main Next.js app — run via tsx under the
 * `spaceworker-browser.service` systemd unit, listening on 127.0.0.1 only,
 * gated by the BROWSER_SERVER_TOKEN bearer secret. It owns the real Chrome/Neko
 * browser footprint (never the Next.js process — PLAN.md §197) and keeps the
 * in-app `userId -> (pid, container)` process registry the admin kill-switch
 * reads from.
 *
 * Streaming contract (deploy-side — see browser-server/README.md): each session
 * gets its own Neko container exposing its web client on a per-session host
 * port; the VPS front reverse-proxies `${APP_BASE_URL}/browser/<sessionId>/`
 * (including the WebSocket upgrade) to that port. The app records the port this
 * server returns and the dashboard panel iframes the connect URL.
 *
 * SPIKE SURFACE: the exact playwright-vnc image/env/volume invocation in buildPlaywrightVncArgs()
 * is what must be validated against a real container on the VPS before relying
 * on it (see the spike checklist at the bottom of this file). The process-
 * management layer around it (registry, kill, stop, restart) is ordinary
 * child_process code and needs no spike.
 */
import { createServer, get as httpGet, type IncomingMessage, type ServerResponse } from "http";
import { execFile } from "child_process";
import { promisify } from "util";
import { randomBytes } from "crypto";
import { dirname, resolve } from "path";
import { chmod, mkdir, readFile, readdir, rm, stat, writeFile } from "fs/promises";
import httpProxy from "http-proxy";
import { WebSocket } from "ws";
import { startRelayIngress } from "./relay-ingress";
import {
  cdpDockerArgs,
  pinnedDockerArgs,
  CONTAINER_CDP_PORT,
  CONTAINER_DEVTOOLS_PORT,
  CONTAINER_SWFWD_PATH,
} from "./chromium-session-config";
import {
  ensurePinnedBrowser,
  versionDirName,
  containerPinnedVersionRoot,
} from "./pinned-chromium";

const execFileAsync = promisify(execFile);

const PORT = Number(process.env.BROWSER_SERVER_PORT ?? 3401);
const HOST = process.env.BROWSER_SERVER_BIND ?? "127.0.0.1";
const TOKEN = process.env.BROWSER_SERVER_TOKEN;
// Confirmed live on the VPS 2026-09-04: GHCR's current path is a nested repo
// name (neko/chromium), not the old colon-tag form (neko:chromium) — the
// latter is denied ("error from registry: denied") since that repo/tag no
// longer resolves under m1k1o/neko directly.
const PLAYWRIGHT_VNC_IMAGE = process.env.BROWSER_PLAYWRIGHT_VNC_IMAGE ?? "ghcr.io/softdeployautomation-sketch/spaceworker/playwright-vnc:latest";
const HOST_PUBLIC_IP = process.env.BROWSER_HOST_PUBLIC_IP ?? "";
// Clone egress ingress (TASK_118 B8-3). The work PC's relay binds loopback on
// its OWN machine, so our hosted clone browser could never reach it — the old
// "replayed over the Mesh tunnel" note described something never implemented.
// The relay therefore dials OUT to us and this listener serves the browser's
// proxied conns over those outbound connections: no inbound port, no firewall
// rule and no router change on a customer machine.
//
// Started ONLY when a token is configured: an unauthenticated tunnel listener
// would be an open proxy for anything that could dial the port. Bound to the
// public interface by default because the devices are remote.
const RELAY_INGRESS_TOKEN = process.env.RELAY_INGRESS_TOKEN ?? "";
const RELAY_INGRESS_PORT = Number(process.env.RELAY_INGRESS_PORT ?? 3402);
const RELAY_INGRESS_BIND = process.env.RELAY_INGRESS_BIND ?? "0.0.0.0";
// TASK_118 B8-2 — the address a customer device's relay actually DIALS from
// the public internet (distinct from RELAY_INGRESS_BIND, which is where WE
// listen — "0.0.0.0" is not itself a reachable address). This service is the
// only place that knows RELAY_INGRESS_TOKEN at all (the main Next.js app's
// own .env does not have it — kept that way on purpose so the shared ingress
// secret lives in exactly one place); GET /relay/tunnel-config, below, is how
// the main app's relay-install flow learns what a device should dial without
// ever holding the raw secret itself, the same trust boundary every other
// browser-server route already uses (Bearer BROWSER_SERVER_TOKEN).
const RELAY_INGRESS_PUBLIC_HOST = process.env.RELAY_INGRESS_PUBLIC_HOST ?? "207.244.224.57:3402";
// FIXED 2026-09-25 (real click-through test, ERR_PROXY_CONNECTION_FAILED) —
// the address a clone's own container actually reaches THIS host at, for the
// per-device listener (openDeviceListener). Distinct from every other
// RELAY_INGRESS_* constant above, which are about how a customer's DEVICE
// reaches us over the internet: this is host<-container docker networking,
// not device<-internet. "127.0.0.1" (the original, wrong value here) is the
// container's OWN loopback, not the host's — confirmed live via
// `docker network inspect bridge`, the real gateway is 172.17.0.1 on this
// box. Kept env-overridable rather than hardcoded so a differently-configured
// docker network (a custom bridge, a different subnet) doesn't need a code
// change, only a .env one.
const DOCKER_BRIDGE_GATEWAY = process.env.DOCKER_BRIDGE_GATEWAY ?? "172.17.0.1";
function buildIceServersJson(): string {
  const servers: Array<Record<string, unknown>> = [{ urls: ["stun:stun.l.google.com:19302"] }];
  return JSON.stringify(servers);
}

/** Phase 2 — parse optional `slots` from the start body (default 1). */
function numSlots(body: Record<string, unknown>): number {
  const raw = typeof body.slots === "number" ? body.slots : Number(body.slots);
  if (!Number.isFinite(raw) || raw < 1) return 1;
  return Math.min(Math.floor(raw), 8);
}

/** Phase 2 — parse optional `chromeProfileNames` from the start body. */
function chromeProfileNamesFromBody(body: Record<string, unknown>, slots: number): string[] {
  const raw = body.chromeProfileNames;
  if (!Array.isArray(raw)) {
    const names: string[] = [];
    for (let i = 0; i < slots; i += 1) {
      names.push(i === 0 ? "Default" : `Profile ${i}`);
    }
    return names;
  }
  const names = raw.map((v) => (typeof v === "string" ? v : String(v))).slice(0, slots);
  while (names.length < slots) {
    names.push(names.length === 0 ? "Default" : `Profile ${names.length}`);
  }
  return names;
}
const BASE_PORT = Number(process.env.BROWSER_SESSION_BASE_PORT ?? 32000);
// WebRTC media (the actual video/audio stream) needs its own UDP port range —
// distinct from Neko's single TCP signaling/web port (8080, mapped per-session
// above). Each concurrent session needs a NON-overlapping range published to
// the host, since `-p X-Y:X-Y/udp` binds those exact host ports — two
// containers can't both publish 52000-52100. 20 ports/session comfortably
// covers Neko's real usage and fits MAX_CONCURRENT_SESSIONS (3) inside the
// documented default block with headroom.

interface Session {
  sessionId: string;
  userId: string;
  profileDir: string;
  proxyServerValue: string;
  /**
   * TASK_119A A4 — a session that must be reachable over CDP (a `live` clone
   * injects its captured cookies this way). Implies: a non-default
   * user-data-dir, DevTools on, the swfwd forwarder running in the container,
   * and a HOST-LOOPBACK port publish (cdpHostPort below).
   */
  cdp: boolean;
  /**
   * TASK_117's blocker list, carried here so it is enforced in one place: a
   * clone session must not be launched browse-without-sign-in, and must name
   * its profile's own password store (the container has no keyring).
   */
  cloneMode: boolean;
  /**
   * TASK_135 §3 — the pinned browser build this session must run, if the caller
   * resolved one. `pinnedRoot` is the host-side cache dir that gets mounted
   * read-only; `pinnedBrowserPath` is what Chromium is executed from inside the
   * container; `pinnedBrowserVersion` is recorded as evidence of what was
   * actually delivered (never as an intention).
   */
  pinnedRoot: string | null;
  pinnedBrowserPath: string | null;
  /** Where the cache dir above is mounted in the container. */
  pinnedContainerRoot: string | null;
  /** The same binary's path on the HOST — checked for existence before launch. */
  pinnedHostBinaryPath: string | null;
  pinnedBrowserVersion: string | null;
  /** True when this launch had to download the build (false = cache hit). */
  pinnedDownloaded: boolean;
  /**
   * TASK_135 §5 — reopen the previous session's tabs. Set by the app once it has
   * actually staged a restored `Sessions/` directory, because the flag on its own
   * does nothing useful and a flag without files would be a lie in the record.
   */
  restoreLastSession: boolean;
  /**
   * TASK_135 §4 — source-device identity, so sites do not see a Linux container
   * where a Windows work PC should be. Validated in chromium-session-config
   * (the values are interpolated into the conf's shell command line).
   */
  userAgent: string | null;
  lang: string | null;
  /**
   * Phase 2 — multi-profile slots. Number of profile windows to launch in the
   * container (1 = single profile, default for all existing sessions). Each
   * slot uses a distinct --profile-directory subdirectory within the same
   * mounted profile dir: slot 0 = 'Default', slot 1 = 'Profile 1', etc.
   */
  slots: number;
  /** Per-slot Chromium profile directory names, aligned with slot index. */
  chromeProfileNames: string[];
  /** Which leased slot this session owns. One session = one slot container. */
  slotIndex: number;
  /** Chromium `--profile-directory` for this session's slot. */
  chromeProfileName: string;
  /** Persistent per-slot profile dir under profileDir (shared across sessions). */
  slotDir: string;
  /** The host-loopback port the container's CDP forwarder is published on (slot 0). */
  cdpHostPort: number | null;
  /**
   * TASK_239 — did the CONTAINER prove it can reach the proxy it was pointed
   * at? null = no proxy (direct session). A host-side curl says nothing about
   * this path: the container dials the bridge gateway, not loopback.
   */
  proxyReachable: boolean | null;
  pid: number | null;
  /** Primary (slot 0) container name. */
  containerName: string | null;
  /** Primary (slot 0) host port. */
  port: number | null;
  /** Per-slot container info: slot index → { name, port, cdpHostPort }. Slot 0 mirrors containerName/port/cdpHostPort. */
  slotContainers: Map<number, { name: string; port: number; cdpHostPort: number | null }>;
  status: string; // "starting" | "running" | "stopped" | "idle"
  startedAt: number;
  // Neko's own login gate (separate from our app's auth) — generated once
  // per container and passed through so the frontend can auto-login via
  // Neko's documented ?usr=&pwd= URL params instead of showing customers a
  // login screen for a password they were never given (a real gap: this was
  // previously generated fresh inside buildPlaywrightVncArgs() and discarded
  // immediately after building the docker args, never reaching the client).
}

const registry = new Map<string, Session>();
// Phase B — pre-warmed standby containers, one per (profileDir, slotIndex).
// Standby containers are launched with CDP already published and swfwd already
// forwarding, so a real session can adopt exactly one of them (instant start)
// while the rest stay warm for other users. Keyed by `${profileDir}#${slot}`.
interface StandbySlot {
  key: string;
  prewarmSessionId: string;
  profileDir: string;
  slotDir: string;
  slotIndex: number;
  chromeProfileName: string;
  containerName: string;
  port: number;
  cdpHostPort: number;
  /** Page URL the standby was last pointed at, to avoid reloading on re-prewarm. */
  startUrl?: string;
}
const standbySlots = new Map<string, StandbySlot>();
// Slot keys currently being launched, so concurrent prewarm calls don't race
// into two containers for the same slot, and the orphan reaper doesn't remove
// a container mid-launch.
const launchingKeys = new Set<string>();
// Container names that must never be reaped while a launch is in flight.
const protectedContainers = new Set<string>();
// TASK_118 B8-2 — device-listener close handles, keyed by sessionId, so
// /sessions/stop and /sessions/kill can tear down that session's dedicated
// relay-ingress listener alongside the container. Never left dangling: an
// orphaned listener would keep offering that device's egress after the clone
// it belonged to is gone.
const deviceListenerBySession = new Map<string, { port: number; close: () => void }>();
let portCursor = 0;

// Ports stay reserved for the lifetime of the process (or until the session
// using them stops). Without this, a crashed/restarted browser-server could
// hand out a port that a still-running orphan container is already holding,
// which is exactly how `Bind for 0.0.0.0:32001 failed: port is already
// allocated` happened.
const reservedPorts = new Set<number>();
const MAX_PORT_PROBES = 4096;

function reserveFreePort(port: number | null): void {
  if (port !== null && port !== undefined) reservedPorts.delete(port);
}

function allocatePort(): number {
  for (let i = 0; i < MAX_PORT_PROBES; i += 1) {
    const port = BASE_PORT + portCursor;
    portCursor += 1;
    if (!reservedPorts.has(port)) {
      reservedPorts.add(port);
      return port;
    }
  }
  throw new Error("no_free_browser_port");
}

// media range are allocated together, so they stay in lockstep and never
// drift out of sync across restarts.

// TASK_119A A4 — where the swfwd forwarder binary lives on the host. Built by
// scripts/engine-dist.mjs (`swfwd-linux-amd64`, a static linux/amd64 binary)
// and rsynced with the other deploy artifacts, so it is versioned and hashed
// alongside the Windows device bundle. Overridable for a different deploy
// layout; a missing binary is a hard launch failure for a CDP session, never a
// silent fallback (see startInternal).
const SWFWD_BIN =
  process.env.SWFWD_BIN ??
  resolve(process.env.CLONE_ENGINE_DIST_DIR ?? "engine-dist", "swfwd-linux-amd64");
// Host-loopback port range for CDP publishes. Must not overlap BASE_PORT
// bound on the host for every session, and a collision would fail the container
// start with a docker port-allocation error.
const CDP_BASE_PORT = Number(process.env.BROWSER_CDP_BASE_PORT ?? 33000);

let cdpCursor = 0;

function allocateCdpHostPort(): number {
  for (let i = 0; i < MAX_PORT_PROBES; i += 1) {
    const port = CDP_BASE_PORT + cdpCursor;
    cdpCursor += 1;
    if (!reservedPorts.has(port)) {
      reservedPorts.add(port);
      return port;
    }
  }
  throw new Error("no_free_cdp_port");
}

function containerName(sessionId: string): string {
  return `spaceworker-browser-${sessionId}`;
}

// CONFIRMED LIVE 2026-09-07: NEKO_BROWSER_ARGS is NOT read by this image at
// all — ghcr.io/m1k1o/neko/chromium bakes a FIXED, hardcoded Chromium command
// line into /etc/neko/supervisord/chromium.conf at build time (loaded via
// supervisord's `[include] files=/etc/neko/supervisord/*.conf`). Verified by
// launching a real session with NEKO_BROWSER_ARGS set and inspecting the
// actual running Chromium process's argv inside the container: no
// --proxy-server flag anywhere, despite the container's own shell having
// live, working connectivity to that exact proxy address. Every exit-node
// selection has therefore been a silent no-op for real browsing traffic
// since this feature was built — sessions always went direct.
// Fix: generate a per-session copy of that same conf file with
// --proxy-server appended, and bind-mount it over the image's built-in one
// (supervisord reads whatever's on disk at container start, so a host-side
// bind mount is sufficient — no image rebuild needed).
// Where the per-session chromium.conf lives. MUST NOT sit inside the app dir:
// confirmed live 2026-09-24, a runtime directory under /opt/spaceworker makes
// `next build` fail outright — Turbopack indexes the project root and dies on
// the first file it cannot read ("raw_read_dir failed … Permission denied (os
// error 13)"), and container/Chromium-created files are owner-only (0600) while
// the build runs as the service user (trmm). That is what turned a copy-only
// deploy into a failed build with a stale `.next`.
// Default: a sibling of BROWSER_PROFILE_BASE_DIR (/var/spaceworker/profiles ->
// /var/spaceworker/sessions-tmp), i.e. outside the app root. The cwd-relative
// fallback preserves local dev behaviour when neither env var is set.
function buildPlaywrightVncArgs(session: Session): string[] {
  const profileMount = `${session.profileDir}:/home/user/chrome-profile`;
  const args: string[] = [
    "run",
    "-d",
    "--rm",
    "--name", session.containerName!,
    "-p", `${session.port}:6080`,
    "-v", profileMount,
    "-e", "CHROME_PROFILE_DIR=/home/user/chrome-profile",
    "-e", "CHROME_FLAGS=--no-sandbox --disable-dev-shm-usage --disable-blink-features=AutomationControlled --use-gl=angle --use-angle=swiftshader --enable-unsafe-swiftshader --ignore-gpu-blocklist --disable-features=IsolateOrigins,site-per-process --window-size=1920,1080 --lang=en-US --no-first-run --no-default-browser-check --webrtc-ip-handling-policy=disable_non_proxied_udp",
  ];
  args.push(
    ...cdpDockerArgs({
      cdp: session.cdp,
      cdpHostPort: session.cdpHostPort,
      swfwdPath: SWFWD_BIN,
    }),
  );
  if (session.cdp) {
    // The Dockerfile CMD only opens --remote-debugging-port when this env is set.
    // The private (non-CDP) browser must launch WITHOUT a DevTools port — an open
    // CDP endpoint is itself a bot tell. Clone/CDP sessions still need it.
    args.push("-e", "CHROME_REMOTE_DEBUG=1");
  }
  // Phase 2 — per-slot Chromium profile directories. slot 0 = 'Default',
  // slots 1..N = 'Profile N'. Keep a single profile mount; each Chromium
  // window uses --profile-directory to select its subdir within it.
  const primaryProfile = session.chromeProfileNames[0] ?? "Default";
  const hideBubble = "--hide-crash-restore-bubble";
  let chromeFlags = session.proxyServerValue
    ? `--proxy-server=${session.proxyServerValue} `
    : "";
  // --webrtc-ip-handling-policy=disable_non_proxied_udp stops WebRTC ICE from
  // leaking the container/private IP (host candidate) or the real egress IP
  // (STUN srflx candidate) around any proxy; noVNC does not use WebRTC, so
  // nothing here depends on proxied UDP. See browser-server/Dockerfile.
  chromeFlags += `--no-sandbox --disable-dev-shm-usage --disable-blink-features=AutomationControlled --use-gl=angle --use-angle=swiftshader --enable-unsafe-swiftshader --ignore-gpu-blocklist --disable-features=IsolateOrigins,site-per-process --window-size=1920,1080 --lang=en-US --no-first-run --no-default-browser-check --webrtc-ip-handling-policy=disable_non_proxied_udp --profile-directory=${primaryProfile} ${hideBubble}`;
  args.push(
    "-e",
    "CHROME_PROFILE_DIR=/home/user/chrome-profile",
    "-e",
    `CHROME_FLAGS=${chromeFlags.trim()}`,
    "-e",
    `CHROME_SLOTS=${session.slots}`,
    "-e",
    `CHROME_PROFILE_NAMES=${JSON.stringify(session.chromeProfileNames)}`,
    "-e",
    "TZ=America/Chicago",
    "-e",
    "LANG=en_US.UTF-8",
    "-e",
    "LC_ALL=en_US.UTF-8",
  );
  if (session.pinnedBrowserPath) {
    if (!session.pinnedRoot || !session.pinnedContainerRoot) {
      throw new Error("pinned_browser_mount_unconfigured");
    }
    args.push(
      ...pinnedDockerArgs({
        pinnedRoot: session.pinnedRoot,
        containerVersionRoot: session.pinnedContainerRoot,
      }),
    );
  }
  args.push(PLAYWRIGHT_VNC_IMAGE);
  return args;
}

async function docker(...args: string[]): Promise<string> {
  const { stdout } = await execFileAsync("docker", args, { timeout: 120_000 });
  if (args[0] === "run" || args[0] === "create") {
    return stdout.split("\n")[0]?.trim() ?? "";
  }
  return stdout.trim();
}

/**
 * Clipboard bridge. noVNC 1.5 has NO automatic clipboard — its only path is a
 * manual textarea panel — so plain Ctrl+C/Ctrl+V across the VNC boundary does
 * not sync (owner report 2026-12-09). These helpers read/write the X CLIPBOARD
 * selection inside the session's own container via `xclip`, exposed through the
 * Bearer-gated routes below and driven by components/browser-session-panel.tsx.
 *
 * Text is capped so an absurd payload can neither blow the exec argv limit nor
 * make one request hold the container hostage.
 */
const CLIPBOARD_MAX_CHARS = 200_000;

/** The running container for a session, or null when it is not live. */
function clipboardContainer(sessionId: string): string | null {
  const session = registry.get(sessionId);
  if (!session || session.status !== "running") return null;
  return session.containerName ?? null;
}

async function readContainerClipboard(container: string): Promise<string> {
  // `timeout ... || true`: with no selection owner xclip blocks waiting; an
  // empty clipboard must return quickly, not hang the request.
  return docker(
    "exec",
    container,
    "sh",
    "-c",
    "timeout 3 xclip -selection clipboard -o || true",
  );
}

async function writeContainerClipboard(container: string, text: string): Promise<void> {
  // base64 keeps arbitrary bytes off the shell command line. xclip reads stdin,
  // then stays behind in the container to own the X CLIPBOARD selection.
  const encoded = Buffer.from(text, "utf8").toString("base64");
  await docker(
    "exec",
    container,
    "sh",
    "-c",
    `printf %s '${encoded}' | base64 -d | xclip -selection clipboard -in`,
  );
}

async function waitRunning(container: string): Promise<boolean> {
  for (let i = 0; i < 10; i++) {
    try {
      const state = (await docker("inspect", "-f", "{{.State.Running}}", container)).trim();
      if (state === "true") return true;
    } catch {
      /* still baking — keep polling */
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  return false;
}

// Docker's own "Running" state only means the container's entrypoint process
// started — it says nothing about whether Neko's web/WebSocket server INSIDE
// the container has actually finished booting (it launches Chromium first,
// which can take several more seconds). Marking status "running" right after
// waitRunning() — as this used to do — told the frontend to connect before
// the stream was actually ready, surfacing as "Session stream unavailable"
// (confirmed: the exact error text the httpProxy error handler below
// returns) even though the session would have worked fine a few seconds
// later. This polls the actual mapped port until Neko answers.
function waitPortReady(port: number, timeoutMs: number): Promise<boolean> {
  return new Promise((resolvePromise) => {
    const deadline = Date.now() + timeoutMs;
    const attempt = () => {
      const req = httpGet({ host: "127.0.0.1", port, path: "/", timeout: 2000 }, (res) => {
        res.resume(); // drain so the socket can close cleanly
        resolvePromise(true);
      });
      req.on("error", () => {
        if (Date.now() >= deadline) {
          resolvePromise(false);
        } else {
          setTimeout(attempt, 500);
        }
      });
      req.on("timeout", () => req.destroy());
    };
    attempt();
  });
}

// Phase 2 step 2.5 — tile Chromium windows via raw CDP Browser.setWindowBounds.
// Connects to the CDP forwarder's published port, fetches /json/version for the
// browser WebSocket URL (Chrome's /json does NOT expose a "browser" target —
// that only exists on /json/version), lists page targets, and arranges up to
// 4 pages in a 2×2 grid at 640×360 each. Best-effort: a tiling failure never
// fails session startup.
async function tileBrowserWindows(cdpHostPort: number, maxSlots: number): Promise<void> {
  // /json/version returns the browser-level target with its webSocketDebuggerUrl.
  let version: { webSocketDebuggerUrl: string };
  try {
    version = await new Promise<{ webSocketDebuggerUrl: string }>((resolve, reject) => {
      httpGet(
        { host: "127.0.0.1", port: cdpHostPort, path: "/json/version", timeout: 5000 },
        (res) => {
          let data = "";
          res.on("data", (chunk) => (data += chunk));
          res.on("end", () => resolve(JSON.parse(data) as { webSocketDebuggerUrl: string }));
          res.on("error", reject);
        },
      );
    });
  } catch {
    return; // CDP not yet answerable — tiling is best-effort
  }

  const ws = new WebSocket(version.webSocketDebuggerUrl);
  // `ws` never throws synchronously for a connection failure; it emits an
  // unhandled 'error' event, which used to take down the whole browser-server
  // process (`WebSocket was closed before the connection was established`).
  const closeQuietly = (): void => {
    try {
      ws.close();
    } catch {
      /* already closed / never opened */
    }
  };
  try {
    await new Promise<void>((resolve, reject) => {
      const onOpen = (): void => {
        ws.removeEventListener("error", onError);
        resolve();
      };
      const onError = (): void => {
        ws.removeEventListener("open", onOpen);
        reject(new Error("cdp_ws_error"));
      };
      ws.addEventListener("open", onOpen);
      ws.addEventListener("error", onError);
      setTimeout(() => reject(new Error("cdp_ws_open_timeout")), 5_000).unref?.();
    });
  } catch {
    closeQuietly();
    return; // CDP socket never opened — tiling is best-effort
  }
  // Permanent guard for the lifetime of the socket so a later transport error
  // can never surface as an unhandled 'error' event.
  ws.addEventListener("error", () => closeQuietly());

  const sendCommand = (method: string, params: Record<string, unknown>): Promise<unknown> =>
    new Promise((resolve, reject) => {
      if (ws.readyState !== WebSocket.OPEN) {
        reject(new Error("cdp_ws_not_open"));
        return;
      }
      const id = Math.floor(Math.random() * 1_000_000);
      const once = (event: import("ws").WsEvent) => {
        try {
          const parsed = JSON.parse(event.data);
          if (parsed.id === id) {
            ws.removeEventListener("message", once);
            if (parsed.error) reject(new Error(parsed.error.message));
            else resolve(parsed.result);
          }
        } catch {
          /* ignore malformed frames */
        }
      };
      ws.addEventListener("message", once);
      try {
        ws.send(JSON.stringify({ id, method, params }));
      } catch (err) {
        ws.removeEventListener("message", once);
        reject(err instanceof Error ? err : new Error("cdp_send_failed"));
        return;
      }
      setTimeout(() => {
        ws.removeEventListener("message", once);
        reject(new Error(`cdp timeout: ${method}`));
      }, 5000).unref?.();
    });

  try {
    await sendCommand("Target.setAutoAttach", { autoAttach: true, waitForDebuggerOnStart: false });
    const targetsResult = (await sendCommand("Target.getTargets", {})) as {
      targetInfos: Array<{ targetId: string; type: string; title: string; url: string }>;
    };
    const pages = targetsResult.targetInfos.filter((t) => t.type === "page").slice(0, maxSlots);
    for (const [index, page] of pages.entries()) {
      const { windowId } = (await sendCommand("Browser.getWindowForTarget", {
        targetId: page.targetId,
      })) as { windowId: number };
      const col = index % 2;
      const row = Math.floor(index / 2);
      await sendCommand("Browser.setWindowBounds", {
        windowId,
        bounds: { left: col * 640, top: row * 360, width: 640, height: 360, windowState: "normal" },
      });
    }
  } catch {
    /* tiling failed — best-effort, session continues */
  } finally {
    closeQuietly();
  }
}

// Chromium creates its own subdirectories/files inside the profile mount using
// its own default (restrictive, owner-only) permissions — the one-time
// chmod 777 applied when a profile is first created (lib/browser-profiles.ts)
// only covers the top-level directory, not content Chromium writes afterward.
// If a LATER container run happens to use a different effective uid (e.g. an
// image update, or any host-side process touching the directory), those
// owner-only subdirectories become unwritable, and Chromium crash-loops with
// "mkdir ... Permission denied" (confirmed live via a diagnostic container run
// on 2026-09-04). A killed/crashed container can also leave behind Chromium's
// SingletonLock/-Cookie/-Socket files, which then make every future launch
// fail with "profile appears to be in use by another Chromium process" even
// though nothing is actually still running. Run before every start so a
// profile heals itself regardless of how the previous session ended.
async function cleanupProfileDir(profileDir: string): Promise<void> {
  try {
    await chmod(profileDir, 0o777);
    const entries = await readdir(profileDir).catch(() => [] as string[]);
    await Promise.all(
      entries
        .filter((name) => name.startsWith("Singleton"))
        .map((name) => rm(`${profileDir}/${name}`, { force: true }).catch(() => {})),
    );
    await execFileAsync("chmod", ["-R", "777", profileDir]).catch(() => {});
  } catch {
    // Best-effort — a permission/lock problem this can't fix will still
    // surface clearly via the container's own crash logs.
  }
}

// A real cross-process lock, separate from Chromium's own Singleton* files.
// Chromium's files are unreliable here because cleanupProfileDir() deliberately
// removes them before every launch to heal crashed profiles. This lock is a
// directory (atomic mkdir) inside the profile mount, so solver jobs and
// interactive sessions that share a profile cannot both start Chrome.
const PROFILE_LOCK_NAME = ".spaceworker-lock";

class ProfileLockError extends Error {
  readonly status = 409;
  constructor(message: string) {
    super(message);
    this.name = "ProfileLockError";
  }
}

interface ProfileLockOwner {
  sessionId?: string;
  pid?: number;
  startedAt?: number;
}

async function readProfileLockOwner(profileDir: string): Promise<ProfileLockOwner | null> {
  try {
    const raw = await readFile(resolve(profileDir, PROFILE_LOCK_NAME, "owner.json"), "utf8");
    const parsed = JSON.parse(raw) as ProfileLockOwner;
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch {
    return null;
  }
}

function pidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "EPERM";
  }
}

async function acquireProfileLock(profileDir: string, sessionId: string): Promise<void> {
  const lockDir = resolve(profileDir, PROFILE_LOCK_NAME);
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      await mkdir(lockDir);
      await writeFile(
        resolve(lockDir, "owner.json"),
        JSON.stringify({ sessionId, pid: process.pid, startedAt: Date.now() }),
        "utf8",
      );
      return;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
      const owner = await readProfileLockOwner(profileDir);
      if (owner && typeof owner.pid === "number" && pidAlive(owner.pid)) {
        throw new ProfileLockError("profile_in_use");
      }
      // No owner, dead process, or a stale lock from a previous browser-server
      // process — remove it and retry once.
      await rm(lockDir, { recursive: true, force: true }).catch(() => {});
    }
  }
  throw new ProfileLockError("profile_in_use");
}

async function releaseProfileLock(profileDir: string, sessionId: string): Promise<void> {
  const owner = await readProfileLockOwner(profileDir);
  if (owner && owner.sessionId && owner.sessionId !== sessionId && owner.pid !== process.pid) {
    return;
  }
  await rm(resolve(profileDir, PROFILE_LOCK_NAME), { recursive: true, force: true }).catch(() => {});
}

/**
 * TASK_135 §3 — the pinned-build request from a caller, validated BEFORE any
 * work happens. Shape errors are 400s: the request is built by our own app, so a
 * malformed one is a programming error rather than a runtime condition, and it
 * must not get as far as a download.
 */
function parsePinnedRequest(value: unknown): {
  request: { fullVersion: string; downloadUrl: string } | null;
  problem?: string;
} {
  if (value === undefined || value === null) return { request: null };
  if (typeof value !== "object") {
    return { request: null, problem: "pinnedBrowser must be an object" };
  }
  const raw = value as { fullVersion?: unknown; downloadUrl?: unknown };
  const fullVersion = typeof raw.fullVersion === "string" ? raw.fullVersion.trim() : "";
  const downloadUrl = typeof raw.downloadUrl === "string" ? raw.downloadUrl.trim() : "";
  if (!versionDirName(fullVersion)) {
    return { request: null, problem: "pinnedBrowser.fullVersion is not a version" };
  }
  if (!/^https?:\/\//.test(downloadUrl)) {
    return { request: null, problem: "pinnedBrowser.downloadUrl must be http(s)" };
  }
  return { request: { fullVersion, downloadUrl } };
}

/**
 * TASK_239 — prove the container's OWN route to the proxy, not the host's.
 * The session's Chromium dials `proxyServerValue` from inside the container;
 * a `/dev/tcp` probe there is the only honest test of that path. Bounded to
 * 3s and never throws; a failure is recorded, not fatal (the app decides).
 */
async function probeContainerProxy(
  containerName: string,
  proxyServerValue: string,
): Promise<boolean | null> {
  if (!proxyServerValue) return null;
  let host: string;
  let port: string;
  try {
    const url = new URL(proxyServerValue);
    host = url.hostname;
    port = url.port;
  } catch {
    return null;
  }
  // BYO hosts are user-supplied and this string runs inside the container's
  // shell: allow only hostname/IP characters and a numeric port.
  if (!host || !/^[A-Za-z0-9._:\[\]-]+$/.test(host) || !/^\d{1,5}$/.test(port)) return null;
  try {
    await docker(
      "exec",
      containerName,
      "/bin/sh",
      "-c",
      `timeout 3 bash -c "</dev/tcp/${host}/${port}"`,
    );
    return true;
  } catch {
    return false;
  }
}

function slotDirFor(profileDir: string, slotIndex: number): string {
  return resolve(profileDir, `slot-${slotIndex}`);
}

function standbyKey(profileDir: string, slotIndex: number): string {
  return `${resolve(profileDir)}#${slotIndex}`;
}

function slotDirInUse(slotDir: string): boolean {
  const target = resolve(slotDir);
  for (const session of registry.values()) {
    if (session.status !== "running" && session.status !== "starting") continue;
    if (session.slotDir && resolve(session.slotDir) === target) return true;
  }
  for (const standby of standbySlots.values()) {
    if (resolve(standby.slotDir) === target) return true;
  }
  return false;
}

// How many noVNC windows to tile. One slot = one container = one window now;
// tiling is best-effort and only matters for legacy multi-slot sessions.
function slotWindowCount(session: Session): number {
  return Math.max(1, session.slotContainers.size);
}

async function startInternal(session: Session): Promise<string> {
  const existing = registry.get(session.sessionId);
  if (existing && existing.status === "running") {
    return existing.containerName ?? ""; // idempotent, no lock churn
  }

  const slotIndex = Number.isInteger(session.slotIndex) && session.slotIndex >= 0 ? session.slotIndex : 0;
  session.slotIndex = slotIndex;
  session.chromeProfileName = (session.chromeProfileName || "Default").trim() || "Default";
  session.slotDir = slotDirFor(session.profileDir, slotIndex);

  // Adopt exactly one pre-warmed standby for this slot, leaving every other
  // slot warm for other users. Never adopt the whole pool (that was the bug
  // that made one start consume every standby).
  const standby = standbySlots.get(standbyKey(session.profileDir, slotIndex));
  if (standby) {
    try {
      return await adoptStandbySlot(session, standby);
    } catch {
      standbySlots.delete(standby.key);
      await docker("rm", "-f", standby.containerName).catch(() => {});
      reserveFreePort(standby.port);
      reserveFreePort(standby.cdpHostPort);
    }
  }

  try {
    await mkdir(session.slotDir, { recursive: true });
  } catch {
    // best effort; docker will fail loudly if the dir can't be made
  }
  await acquireProfileLock(session.slotDir, session.sessionId);
  try {
    return await startInternalLocked(session);
  } catch (err) {
    await releaseProfileLock(session.slotDir, session.sessionId);
    throw err;
  }
}

async function startInternalLocked(session: Session): Promise<string> {
  const entry = registry.get(session.sessionId);
  if (entry && entry.status === "running") {
    return entry.containerName ?? ""; // idempotent
  }
  const slotIndex = session.slotIndex;
  const slotDir = session.slotDir || slotDirFor(session.profileDir, slotIndex);
  session.slotDir = slotDir;

  session.pid = process.pid; // registry owner; real work lives in the docker container
  session.containerName = containerName(`${session.sessionId}-s${slotIndex}`);
  session.port = allocatePort();
  session.slotContainers = new Map();
  if (session.cdp) {
    // Fail FAST, before any container exists: a live clone whose forwarder is
    // not on disk would otherwise come up as a browser nothing can reach, and
    // the failure would surface later as an unexplained injection error.
    const present = await stat(SWFWD_BIN).then(() => true).catch(() => false);
    if (!present) {
      throw new Error(`swfwd_binary_missing: ${SWFWD_BIN}`);
    }
    session.cdpHostPort = allocateCdpHostPort();
  }
  if (session.pinnedBrowserPath) {
    // Same fail-fast reasoning as the forwarder above: a pinned session whose
    // binary is not on disk would come up on nothing at all (the conf execs a
    // path that does not exist), and the error would surface much later as an
    // unexplained dead session.
    const present = await stat(session.pinnedHostBinaryPath ?? "")
      .then((info) => info.isFile())
      .catch(() => false);
    if (!present) {
      throw new Error(`pinned_browser_binary_missing: ${session.pinnedHostBinaryPath}`);
    }
  }
  session.status = "starting";
  registry.set(session.sessionId, session);

  // One leased slot = one container. The per-slot profile dir is locked in
  // startInternal, so two users on the same flow can run concurrently on
  // different slots without ever sharing a Chromium user-data-dir.
  await cleanupProfileDir(slotDir).catch(() => {});
  const chromeProfileName = session.chromeProfileName || "Default";
  const MAX_LAUNCH_ATTEMPTS = session.proxyServerValue ? 2 : 1;
  let lastErr: unknown;
  for (let attempt = 1; attempt <= MAX_LAUNCH_ATTEMPTS; attempt++) {
    try {
      const slotSession: Session = {
        ...session,
        profileDir: slotDir,
        slotDir,
        slots: 1,
        chromeProfileName,
        chromeProfileNames: [chromeProfileName],
        containerName: containerName(`${session.sessionId}-s${slotIndex}`),
        port: allocatePort(),
        cdpHostPort: session.cdp ? allocateCdpHostPort() : null,
      };
      const name = slotSession.containerName;
      const port = slotSession.port;
      if (!name || !port) throw new Error(`slot ${slotIndex} has no container name or port`);
      protectedContainers.add(name);
      const id = await docker(...buildPlaywrightVncArgs(slotSession));
      if (!id) throw new Error(`docker did not return a container id for slot ${slotIndex}`);
      if (!(await waitRunning(name))) {
        throw new Error(`slot ${slotIndex} container never reached running state`);
      }
      if (!(await waitPortReady(port, 20_000))) {
        throw new Error(`slot ${slotIndex} noVNC stream server never became reachable`);
      }
      session.slotContainers = new Map([[slotIndex, { name, port, cdpHostPort: slotSession.cdpHostPort }]]);
      session.containerName = name;
      session.port = port;
      session.cdpHostPort = slotSession.cdpHostPort;
      if (session.cdp && session.cdpHostPort) {
        await docker(
          "exec",
          "-d",
          name,
          CONTAINER_SWFWD_PATH,
          "-listen",
          `0.0.0.0:${CONTAINER_CDP_PORT}`,
          "-target",
          `127.0.0.1:${CONTAINER_DEVTOOLS_PORT}`,
        );
        if (!(await waitPortReady(session.cdpHostPort, 15_000))) {
          throw new Error("swfwd CDP forwarder never became reachable on its published port");
        }
        // Best-effort CDP tiling of page windows (2×2 @ 640×360).
        await tileBrowserWindows(session.cdpHostPort, slotWindowCount(session)).catch(() => {});
      }
      session.proxyReachable = await probeContainerProxy(name, session.proxyServerValue);
      session.status = "running";
      registry.set(session.sessionId, session);
      protectedContainers.delete(name);
      return name;
    } catch (e) {
      lastErr = e;
      // best-effort cleanup so a failed attempt never leaves orphaned containers
      if (session.containerName) {
        await docker("rm", "-f", session.containerName).catch(() => {});
        protectedContainers.delete(session.containerName);
      }
      for (const slot of session.slotContainers.values()) {
        await docker("rm", "-f", slot.name).catch(() => {});
      }
    }
  }
  session.status = "stopped";
  session.containerName = null;
  session.slotContainers = new Map();
  registry.set(session.sessionId, session);
  throw lastErr instanceof Error ? lastErr : new Error(String(lastErr));
}

// Adopt exactly one pre-warmed standby container for a real session. The
// standby was launched with CDP already published and swfwd already running,
// so adoption is a registry rename + profile lock, not a launch.
async function adoptStandbySlot(session: Session, standby: StandbySlot): Promise<string> {
  if (!(await waitRunning(standby.containerName))) {
    throw new Error("standby_container_not_running");
  }
  await acquireProfileLock(standby.slotDir, session.sessionId);
  try {
    session.slotIndex = standby.slotIndex;
    session.chromeProfileName = standby.chromeProfileName;
    session.slotDir = standby.slotDir;
    session.containerName = standby.containerName;
    session.port = standby.port;
    session.cdpHostPort = standby.cdpHostPort;
    session.slotContainers = new Map([
      [standby.slotIndex, { name: standby.containerName, port: standby.port, cdpHostPort: standby.cdpHostPort }],
    ]);
    session.pid = process.pid;
    session.status = "running";
    session.startedAt = Date.now();
    registry.set(session.sessionId, session);
    standbySlots.delete(standby.key);

    if (session.cdp && session.cdpHostPort) {
      // The forwarder usually survived from prewarm; restart it only if the
      // published port stopped answering.
      if (!(await waitPortReady(session.cdpHostPort, 1_500))) {
        await docker(
          "exec",
          "-d",
          standby.containerName,
          CONTAINER_SWFWD_PATH,
          "-listen",
          `0.0.0.0:${CONTAINER_CDP_PORT}`,
          "-target",
          `127.0.0.1:${CONTAINER_DEVTOOLS_PORT}`,
        );
        if (!(await waitPortReady(session.cdpHostPort, 15_000))) {
          throw new Error("swfwd CDP forwarder never became reachable on its published port");
        }
      }
      await tileBrowserWindows(session.cdpHostPort, slotWindowCount(session)).catch(() => {});
    }
    session.proxyReachable = await probeContainerProxy(standby.containerName, session.proxyServerValue);
    return standby.containerName;
  } catch (err) {
    await releaseProfileLock(standby.slotDir, session.sessionId);
    throw err;
  }
}

// Stop standby containers for a profileDir beyond `keepStanding`, lowest slot
// indices retained. Called after demand drops so the pool resolves back to the
// standing count.
async function scaleDownIdleSessions(profileDir: string, keepStanding: number = 3): Promise<{ stopped: number }> {
  const base = resolve(profileDir);
  const mine = [...standbySlots.values()]
    .filter((s) => resolve(s.profileDir) === base)
    .sort((a, b) => a.slotIndex - b.slotIndex);
  let stopped = 0;
  for (const standby of mine.slice(keepStanding)) {
    await docker("rm", "-f", standby.containerName).catch(() => {});
    standbySlots.delete(standby.key);
    reserveFreePort(standby.port);
    reserveFreePort(standby.cdpHostPort);
    stopped += 1;
  }
  return { stopped };
}

// Navigate a standby page to a start URL over CDP. A freshly launched Chrome
// serves about:blank; the visitor should see the flow's target page (e.g. the
// Gmail sign-in screen) while the standby is waiting, not a blank tab.
// Best-effort: navigation failure leaves the standby usable for adoption.
async function cdpNavigate(cdpHostPort: number, url: string): Promise<void> {
  let target: { webSocketDebuggerUrl?: string } | null = null;
  for (let attempt = 0; attempt < 40 && target === null; attempt += 1) {
    target = await new Promise<{ webSocketDebuggerUrl?: string } | null>((resolve) => {
      const req = httpGet(
        { host: "127.0.0.1", port: cdpHostPort, path: "/json/list", timeout: 2000 },
        (res) => {
          let data = "";
          res.on("data", (chunk) => (data += chunk));
          res.on("end", () => {
            try {
              const list = JSON.parse(data) as Array<{ type?: string; webSocketDebuggerUrl?: string }>;
              resolve(list.find((p) => p.type === "page" && p.webSocketDebuggerUrl) ?? null);
            } catch {
              resolve(null);
            }
          });
          res.on("error", () => resolve(null));
        },
      );
      req.on("error", () => resolve(null));
      req.on("timeout", () => {
        req.destroy();
        resolve(null);
      });
    });
    if (target === null) await new Promise((r) => setTimeout(r, 250));
  }
  const wsUrl = target?.webSocketDebuggerUrl;
  if (!wsUrl) throw new Error("cdp_page_unavailable");
  await new Promise<void>((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    const timer = setTimeout(() => {
      try {
        ws.close();
      } catch {
        /* already closed */
      }
      reject(new Error("cdp_navigate_timeout"));
    }, 20_000);
    ws.addEventListener("open", () => {
      ws.send(JSON.stringify({ id: 1, method: "Page.navigate", params: { url } }));
    });
    ws.addEventListener("message", (event: import("ws").WsEvent) => {
      try {
        const msg = JSON.parse(event.data) as { id?: number; error?: { message?: string } };
        if (msg.id !== 1) return;
        clearTimeout(timer);
        try {
          ws.close();
        } catch {
          /* already closed */
        }
        if (msg.error) reject(new Error(msg.error.message ?? "cdp_navigate_failed"));
        else resolve();
      } catch {
        /* ignore non-JSON frames */
      }
    });
    ws.addEventListener("error", () => {
      clearTimeout(timer);
      reject(new Error("cdp_navigate_ws_error"));
    });
  });
}

// Launch one CDP-ready standby container for a specific slot. Idempotent per
// (profileDir, slot): concurrent prewarm calls and a start that is already
// using the slot are both no-ops. Standbys are never registered as sessions;
// they live in standbySlots until a real start adopts exactly one.
async function launchStandbySlot(opts: {
  prewarmSessionId: string;
  profileDir: string;
  slotIndex: number;
  chromeProfileName: string;
  proxyServerValue: string;
  startUrl?: string;
}): Promise<StandbySlot | null> {
  const profileDir = resolve(opts.profileDir);
  const { slotIndex, chromeProfileName } = opts;
  const slotDir = slotDirFor(profileDir, slotIndex);
  const key = standbyKey(profileDir, slotIndex);
  const already = standbySlots.get(key);
  if (already) {
    if (await waitRunning(already.containerName)) {
      // An existing warm container may still be on about:blank (from before a
      // target URL was configured, or after a page reset). Point it at the
      // flow's start page again so the standby preview is meaningful.
      if (opts.startUrl && opts.startUrl !== already.startUrl) {
        await cdpNavigate(already.cdpHostPort, opts.startUrl).catch(() => {});
        already.startUrl = opts.startUrl;
      }
      return already;
    }
    // Standby died (OOM/kill) — drop it and replace rather than leaving a
    // permanently "warm" slot that fails the next adoption.
    standbySlots.delete(key);
    await docker("rm", "-f", already.containerName).catch(() => {});
    reserveFreePort(already.port);
    reserveFreePort(already.cdpHostPort);
  }
  if (launchingKeys.has(key)) return null;
  if (slotDirInUse(slotDir)) return null;

  launchingKeys.add(key);
  let name: string | null = null;
  let port: number | null = null;
  let cdpHostPort: number | null = null;
  try {
    await mkdir(slotDir, { recursive: true }).catch(() => {});
    await cleanupProfileDir(slotDir).catch(() => {});
    name = containerName(`${opts.prewarmSessionId}-s${slotIndex}`);
    protectedContainers.add(name);
    port = allocatePort();
    cdpHostPort = allocateCdpHostPort();
    const standbySession: Session = {
      sessionId: `${opts.prewarmSessionId}-s${slotIndex}`,
      userId: "prewarm",
      profileDir: slotDir,
      proxyServerValue: opts.proxyServerValue,
      cdp: true,
      cloneMode: false,
      pinnedRoot: null,
      pinnedBrowserPath: null,
      pinnedContainerRoot: null,
      pinnedHostBinaryPath: null,
      pinnedBrowserVersion: null,
      pinnedDownloaded: false,
      restoreLastSession: false,
      userAgent: null,
      lang: null,
      slots: 1,
      chromeProfileNames: [chromeProfileName],
      slotIndex,
      chromeProfileName,
      slotDir,
      cdpHostPort,
      proxyReachable: null,
      pid: null,
      containerName: name,
      port,
      slotContainers: new Map(),
      status: "idle",
      startedAt: Date.now(),
    };
    const id = await docker(...buildPlaywrightVncArgs(standbySession));
    if (!id) throw new Error(`docker did not return a container id for standby slot ${slotIndex}`);
    if (!(await waitRunning(name))) {
      throw new Error(`standby slot ${slotIndex} container never reached running state`);
    }
    if (!(await waitPortReady(port, 20_000))) {
      throw new Error(`standby slot ${slotIndex} stream server never became reachable`);
    }
    await docker(
      "exec",
      "-d",
      name,
      CONTAINER_SWFWD_PATH,
      "-listen",
      `0.0.0.0:${CONTAINER_CDP_PORT}`,
      "-target",
      `127.0.0.1:${CONTAINER_DEVTOOLS_PORT}`,
    );
    if (!(await waitPortReady(cdpHostPort, 15_000))) {
      throw new Error(`standby slot ${slotIndex} CDP forwarder never became reachable`);
    }
    const standby: StandbySlot = {
      key,
      prewarmSessionId: opts.prewarmSessionId,
      profileDir,
      slotDir,
      slotIndex,
      chromeProfileName,
      containerName: name,
      port,
      cdpHostPort,
      startUrl: opts.startUrl,
    };
    standbySlots.set(key, standby);
    if (opts.startUrl) {
      await cdpNavigate(cdpHostPort, opts.startUrl).catch((err) => {
        console.warn(
          `[standby] slot ${slotIndex} startUrl navigation failed: ${err instanceof Error ? err.message : String(err)}`,
        );
      });
    }
    return standby;
  } catch (err) {
    if (name) await docker("rm", "-f", name).catch(() => {});
    reserveFreePort(port);
    reserveFreePort(cdpHostPort);
    throw err;
  } finally {
    if (name) protectedContainers.delete(name);
    launchingKeys.delete(key);
  }
}

async function stopInternal(sessionId: string, force: boolean): Promise<void> {
  // TASK_118 B8-2 — close this session's dedicated device listener (if any)
  // unconditionally, before either branch below: an orphaned listener must
  // never survive its clone, whether the stop is graceful or the entry was
  // already lost (e.g. a prior service restart).
  const listener = deviceListenerBySession.get(sessionId);
  if (listener) {
    listener.close();
    deviceListenerBySession.delete(sessionId);
  }
  const entry = registry.get(sessionId);
  if (!entry) {
    // unknown locally — clean anything we may have half-launched
    await docker("rm", "-f", containerName(sessionId)).catch(() => {});
    return;
  }
  // B7 — graceful stop: SIGINT the Chrome PID inside the container, wait for
  // exit (bounded ~10s), then docker rm -f. Keeps cookies/Login Data intact
  // (cleanupProfileDir only touches Singleton* files, never Cookies/Login Data).
  if (entry.containerName && entry.pid) {
    try {
      await docker("exec", entry.containerName, "kill", "-INT", String(entry.pid)).catch(() => {});
      // Wait up to ~10s for Chrome to exit gracefully.
      for (let i = 0; i < 20; i += 1) {
        try {
          const state = (await docker("inspect", "-f", "{{.State.Running}}", entry.containerName!)).trim();
          if (state !== "true") break;
        } catch {
          break; // container already gone
        }
        await new Promise((r) => setTimeout(r, 500));
      }
    } catch {
      // best effort; fall through to docker rm -f
    }
  }
  // Stop all slot containers, not just slot 0.
  for (const slot of entry.slotContainers.values()) {
    await docker("rm", "-f", slot.name).catch(() => {});
    reserveFreePort(slot.port);
    reserveFreePort(slot.cdpHostPort);
  }
  if (entry.containerName) {
    await docker("rm", "-f", entry.containerName).catch(() => {});
  }
  // Heal the profile on every stop too, not just on the next start — a
  // service restart (systemctl restart spaceworker-browser) kills every live
  // container out from under this process without ever calling stopInternal,
  // which is exactly why startInternal ALSO cleans up defensively; this call
  // covers the normal stop path so a clean stop never leaves stale locks.
  const stopDir = entry.slotDir || entry.profileDir;
  await cleanupProfileDir(stopDir);
  await releaseProfileLock(stopDir, entry.sessionId);
  reserveFreePort(entry.port);
  reserveFreePort(entry.cdpHostPort);
  entry.pid = null;
  entry.containerName = null;
  entry.port = null;
  entry.cdpHostPort = null;
  entry.slotContainers = new Map();
  entry.status = "stopped";
  if (force) {
    registry.delete(sessionId);
  } else {
    registry.set(sessionId, entry);
  }
}

/** --- HTTP layer --- */

async function readBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  let raw = "";
  for await (const chunk of req) raw += chunk;
  if (!raw) return {};
  try {
    return JSON.parse(raw) as Record<string, unknown>;
  } catch {
    return {};
  }
}

function json(res: ServerResponse, status: number, payload: unknown): void {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(payload));
}

function authorize(req: IncomingMessage): boolean {
  const header = req.headers.authorization ?? "";
  return TOKEN !== undefined && TOKEN.length > 0 && header === `Bearer ${TOKEN}`;
}

function publicSession(s: Session) {
  return {
    sessionId: s.sessionId,
    userId: s.userId,
    profileDir: s.profileDir,
    containerName: s.containerName,
    port: s.port,
    status: s.status,
    startedAt: s.startedAt,
    // Host-loopback only, and only ever set for a session that asked for CDP —
    // reported for observability (an admin can see which port to probe), never
    // as something a caller may treat as reachable from outside the host.
    cdpPort: s.cdpHostPort,
  };
}

// Public browser-streaming proxy: nginx forwards ALL /browser/* traffic here
// (one static location block, no dynamic per-session config needed) and this
// process looks up the session's actual Neko container port from its own
// in-memory registry, then proxies onward — both plain HTTP (Neko's web
// assets) and the WebSocket upgrade (the real video/input stream). This path
// is reached directly by the customer's browser via nginx and deliberately
// does NOT require the internal Authorization bearer token the rest of this
// API does — there is no way for an end-user's <iframe> to carry that header.
const browserProxy = httpProxy.createProxyServer({ ws: true });
browserProxy.on("error", (err, _req, res) => {
  console.error("browser proxy error:", err);
  if (res && "writeHead" in res && !res.headersSent) {
    (res as ServerResponse).writeHead(502, { "Content-Type": "application/json" });
    (res as ServerResponse).end(JSON.stringify({ error: "Session stream unavailable" }));
  }
});

// Standby slots are addressed as `<prewarmSessionId>-s<slot>` (e.g.
// `sbacme-s2`), so the captured id must allow hyphens; real sessions are
// still alphanumeric and match unchanged.
const BROWSER_PATH_RE = /^\/browser\/([a-z0-9][a-z0-9-]*)\//i;

function sessionPortForProxyPath(url: string): number | null {
  const m = BROWSER_PATH_RE.exec(url);
  if (!m) return null;
  const id = m[1];
  const session = registry.get(id);
  if (session && session.status === "running" && session.port) return session.port;
  // Standby windows are not registry sessions, but they are real containers
  // and their pre-warm URL should stream until a job adopts/consumes them.
  for (const standby of standbySlots.values()) {
    if (`${standby.prewarmSessionId}-s${standby.slotIndex}` === id) return standby.port;
  }
  return null;
}

// Neko serves its own web app rooted at "/" — it has no idea it's being
// reached via our own "/browser/<sessionId>/" routing prefix. Forwarding
// req.url to the container UNCHANGED (as this used to do) means Neko sees
// e.g. "/browser/abc123/" and 404s, since it only knows about paths like
// "/" or "/api/...". Strip our prefix before proxying so Neko sees exactly
// the path it actually expects.
function stripBrowserPrefix(url: string): string {
  return url.replace(BROWSER_PATH_RE, "/") || "/";
}

// A client can build `//browser/<id>/...` when its WebSocket `path` setting
// begins with a slash — noVNC 1.0.0 does exactly this (`url += '/' + path`).
// nginx forwards the double slash unchanged (confirmed live 2026-12-03), and an
// unnormalized URI misses BROWSER_PATH_RE entirely → 404 → "Failed to connect".
// Collapse repeated slashes in the PATH portion only; leave the query untouched.
function normalizeRequestUrl(url: string): string {
  const [path, query] = url.split("?");
  const collapsed = path.replace(/\/{2,}/g, "/");
  return query === undefined ? collapsed : `${collapsed}?${query}`;
}

// Clone egress ingress (TASK_118 B8-3) — see the RELAY_INGRESS_* comment above.
// Null when unconfigured, so this subsystem keeps working without it.
const egressIngress = RELAY_INGRESS_TOKEN
  ? startRelayIngress({
      bind: RELAY_INGRESS_BIND,
      port: RELAY_INGRESS_PORT,
      token: RELAY_INGRESS_TOKEN,
      log: (msg) => {
        console.log(msg); // subsystem logging convention (tsx service, journald)
      },
    })
  : null;

const server = createServer(async (req, res) => {
  req.url = normalizeRequestUrl(req.url ?? "/");
  const url = (req.url ?? "/").split("?")[0];

  if (url.startsWith("/browser/")) {
    const port = sessionPortForProxyPath(url);
    if (port === null) {
      // A live session can outlive this process (registry is in-memory) or end
      // normally. Either way the iframe must show "ended", not JSON, or the
      // noVNC client spins forever on a 404 body that is not a stream.
      res.writeHead(404, { "content-type": "text/html; charset=utf-8" });
      res.end(
        "<!doctype html><meta charset=utf-8><title>Session ended</title>" +
          "<body style=\"margin:0;display:grid;place-items:center;height:100vh;background:#0b0f14;color:#e6edf3;font:14px system-ui,sans-serif\">" +
          "<div style=\"text-align:center\"><div style=\"font-size:36px;margin-bottom:8px\">&#9209;</div>" +
          "<div>This live session has ended.</div>" +
          "<div style=\"opacity:.6;margin-top:6px\">Start a new run to open a fresh browser window.</div></div></body>",
      );
      return;
    }
    req.url = stripBrowserPrefix(req.url ?? "/");
    browserProxy.web(req, res, { target: `http://127.0.0.1:${port}` });
    return;
  }

  if (!authorize(req)) {
    json(res, 401, { error: "Unauthorized" });
    return;
  }
  if (req.method === "GET" && url === "/health") {
    json(res, 200, { ok: true });
    return;
  }
  if (req.method === "GET" && url === "/sessions") {
    json(res, 200, { sessions: [...registry.values()].map(publicSession) });
    return;
  }
  // Clipboard bridge — read the remote X clipboard (see clipboardContainer).
  if (req.method === "GET" && url === "/sessions/clipboard") {
    const sid = new URL(req.url ?? "/", "http://internal").searchParams.get("sessionId") ?? "";
    if (!/^[a-z0-9]+$/i.test(sid)) {
      json(res, 400, { error: "Invalid sessionId" });
      return;
    }
    const container = clipboardContainer(sid);
    if (!container) {
      json(res, 404, { error: "Session is not running" });
      return;
    }
    try {
      json(res, 200, { ok: true, text: await readContainerClipboard(container) });
    } catch (e) {
      json(res, 500, { error: e instanceof Error ? e.message : "clipboard read failed" });
    }
    return;
  }
  // Clone egress routing (TASK_118 B8-3). Registered by the clone launcher —
  // the only code that knows which device a session egresses through. Handled
  // BEFORE the generic POST branch below, which requires a sessionId.
  if (req.method === "GET" && url === "/relay/stats") {
    json(res, 200, egressIngress ? egressIngress.stats() : { controls: 0, routes: 0, streams: 0, disabled: true });
    return;
  }
  // TASK_118 B8-2 — what a device's relay-install flow needs to dial. The main
  // app never holds RELAY_INGRESS_TOKEN itself (see the const's own comment) —
  // this is the one sanctioned way it learns it, over the SAME Bearer trust
  // boundary every other route here already uses.
  if (req.method === "GET" && url.startsWith("/relay/control-status")) {
    const deviceKey = new URL(req.url ?? "/", "http://internal").searchParams.get("deviceKey") ?? "";
    if (!deviceKey) {
      json(res, 400, { error: "deviceKey query param is required" });
      return;
    }
    json(res, 200, { up: egressIngress ? egressIngress.hasControl(deviceKey) : false });
    return;
  }
  if (req.method === "GET" && url === "/relay/tunnel-config") {
    if (!egressIngress) {
      json(res, 503, { error: "relay ingress disabled (RELAY_INGRESS_TOKEN unset)" });
      return;
    }
    json(res, 200, { tunnelHost: RELAY_INGRESS_PUBLIC_HOST, token: RELAY_INGRESS_TOKEN });
    return;
  }
  // A dedicated, unauthenticated, loopback-only proxy port for exactly one
  // device — see relay-ingress.ts's openDeviceListener doc comment for why
  // this exists (Chrome cannot present the shared port's credential for a
  // fresh, one-shot clone profile). sessionId scopes the listener's lifetime
  // to one launch so /sessions/stop can find and close it.
  if (req.method === "POST" && url === "/relay/device-listener") {
    if (!egressIngress) {
      json(res, 503, { error: "relay ingress disabled (RELAY_INGRESS_TOKEN unset)" });
      return;
    }
    const dlBody = await readBody(req);
    const deviceKey = String(dlBody.deviceKey ?? "");
    const sessionId = String(dlBody.sessionId ?? "");
    if (!deviceKey || !/^[a-z0-9]+$/i.test(sessionId)) {
      json(res, 400, { error: "deviceKey and a valid sessionId are required" });
      return;
    }
    const existing = deviceListenerBySession.get(sessionId);
    if (existing) {
      // Idempotent: a retried launch reuses the same port instead of leaking one.
      json(res, 200, { ok: true, port: existing.port, host: DOCKER_BRIDGE_GATEWAY });
      return;
    }
    try {
      const handle = await egressIngress.openDeviceListener(deviceKey);
      deviceListenerBySession.set(sessionId, handle);
      // `host` is what the CONTAINER should dial (the docker bridge
      // gateway), never 127.0.0.1 — see DOCKER_BRIDGE_GATEWAY's own comment.
      json(res, 200, { ok: true, port: handle.port, host: DOCKER_BRIDGE_GATEWAY });
    } catch (e) {
      json(res, 500, { error: e instanceof Error ? e.message : "device listener failed to start" });
    }
    return;
  }
  if (req.method === "POST" && (url === "/relay/route" || url === "/relay/route/remove")) {
    if (!egressIngress) {
      json(res, 503, { error: "relay ingress disabled (RELAY_INGRESS_TOKEN unset)" });
      return;
    }
    const relayBody = await readBody(req);
    const routingSecret = String(relayBody.routingSecret ?? "");
    // Generated server-side per job; the shape check keeps a malformed or
    // guessed value from ever becoming a routing key.
    if (!/^[a-f0-9]{32,128}$/i.test(routingSecret)) {
      json(res, 400, { error: "Invalid routingSecret" });
      return;
    }
    if (url === "/relay/route/remove") {
      egressIngress.removeRoute(routingSecret);
      json(res, 200, { ok: true, ...egressIngress.stats() });
      return;
    }
    const deviceKey = String(relayBody.deviceKey ?? "");
    if (!deviceKey) {
      json(res, 400, { error: "Invalid deviceKey" });
      return;
    }
    const ttlMs = Number(relayBody.ttlMs ?? 0);
    egressIngress.addRoute(routingSecret, deviceKey, ttlMs > 0 ? ttlMs : undefined);
    json(res, 200, { ok: true, ...egressIngress.stats() });
    return;
  }
  if (req.method === "POST") {
    const body = await readBody(req);
    // Reap is pool-wide, not session-scoped: it must be answered BEFORE the
    // generic sessionId gate below, or an empty body is rejected as an
    // invalid session and orphan cleanup silently never runs.
    if (url === "/sessions/reap") {
      const removed = await reapOrphanContainers();
      json(res, 200, { ok: true, removed });
      return;
    }
    const sessionId = String(body.sessionId ?? "");
    if (!/^[a-z0-9]+$/i.test(sessionId)) {
      json(res, 400, { error: "Invalid sessionId" });
      return;
    }
    // Clipboard bridge — write local text to the remote X clipboard, and with
    // `paste: true` deliver Ctrl+V to the focused remote window in one click.
    if (url === "/sessions/clipboard") {
      const text = typeof body.text === "string" ? body.text : "";
      if (text.length > CLIPBOARD_MAX_CHARS) {
        json(res, 413, { error: "Clipboard text is too large" });
        return;
      }
      const container = clipboardContainer(sessionId);
      if (!container) {
        json(res, 404, { error: "Session is not running" });
        return;
      }
      try {
        await writeContainerClipboard(container, text);
        if (body.paste === true) {
          await docker(
            "exec",
            container,
            "sh",
            "-c",
            "timeout 3 xdotool key --clearmodifiers ctrl+v || true",
          ).catch(() => "");
        }
        json(res, 200, { ok: true });
      } catch (e) {
        json(res, 500, { error: e instanceof Error ? e.message : "clipboard write failed" });
      }
      return;
    }
    try {
      // TASK_135 §3 — install (or find) the pinned build WITHOUT starting a
      // session. This is what lets the app materialise a restored profile only
      // once the build is guaranteed to exist: download first, write the files
      // second, launch third. The other order would leave files staged for a
      // browser the launch then failed to deliver, and the documented fallback
      // would open them with the WRONG build — the corruption the pin exists to
      // prevent.
      if (url === "/pinned/ensure") {
        const pin = parsePinnedRequest(body.pinnedBrowser);
        if (pin.problem || !pin.request) {
          json(res, 400, { error: pin.problem ?? "pinnedBrowser is required" });
          return;
        }
        const installed = await ensurePinnedBrowser(pin.request);
        if (!installed.ok) {
          json(res, 409, { error: installed.error });
          return;
        }
        json(res, 200, {
          ok: true,
          fullVersion: pin.request.fullVersion,
          hostRoot: installed.hostRoot,
          containerBinaryPath: installed.containerBinaryPath,
          downloaded: installed.downloaded,
        });
        return;
      }
      if (url === "/sessions/start") {
        const userId = String(body.userId ?? "");
        const profileDir = String(body.profileDir ?? "");
        // Empty proxyServerValue is valid — direct connection, no exit node.
        const proxyServerValue = String(body.proxyServerValue ?? "");
        // TASK_119A A4 — opted into by the clone launcher only. `cdp` implies a
        // non-default user-data-dir, DevTools, the in-container forwarder and a
        // host-loopback publish; `cloneMode` drops --bwsi and names the
        // container's password store. Both default OFF, so every existing caller
        // (and the private browser) keeps today's behaviour exactly.
        const cdp = body.cdp === true;
        const cloneMode = body.cloneMode === true;
        const restoreLastSession = body.restoreLastSession === true;
        // TASK_135 §4 — identity parity. Optional; absent means no flags at all,
        // which is what keeps every non-clone session's conf unchanged. Length
        // is capped before validation so an absurd value cannot reach the conf
        // builder at all.
        const userAgent = typeof body.userAgent === "string" ? body.userAgent.slice(0, 512).trim() : "";
        const lang = typeof body.lang === "string" ? body.lang.slice(0, 64).trim() : "";
        const slots = numSlots(body);
        const chromeProfileNames = chromeProfileNamesFromBody(body, slots);
        const slotIndexRaw = Number(body.slotIndex ?? 0);
        const slotIndex = Number.isInteger(slotIndexRaw) && slotIndexRaw >= 0 && slotIndexRaw <= 63 ? slotIndexRaw : 0;
        const chromeProfileName =
          typeof body.chromeProfileName === "string" && body.chromeProfileName.trim() !== ""
            ? body.chromeProfileName.trim()
            : chromeProfileNames[slotIndex] ?? (slotIndex === 0 ? "Default" : `Profile ${slotIndex}`);
        if (!userId || !profileDir) {
          json(res, 400, { error: "userId and profileDir are required" });
          return;
        }
        // TASK_135 §3 — the pinned build, installed (or found in the cache)
        // BEFORE a container exists. A version that cannot be delivered is a 409
        // naming the reason, with no container to clean up and no session on the
        // wrong browser. The fallback decision is deliberately NOT taken here:
        // lib/clone-hosted-launch.ts owns the job record and retries explicitly
        // without the pin, so the outcome is recorded rather than silent.
        let pinnedRoot: string | null = null;
        let pinnedBrowserPath: string | null = null;
        let pinnedContainerRoot: string | null = null;
        let pinnedHostBinaryPath: string | null = null;
        let pinnedBrowserVersion: string | null = null;
        let pinnedDownloaded = false;
        const pin = parsePinnedRequest(body.pinnedBrowser);
        if (pin.problem) {
          json(res, 400, { error: pin.problem });
          return;
        }
        if (pin.request) {
          const installed = await ensurePinnedBrowser(pin.request);
          if (!installed.ok) {
            json(res, 409, { error: `pinned_browser_unavailable: ${installed.error}` });
            return;
          }
          pinnedRoot = installed.hostRoot;
          pinnedBrowserPath = installed.containerBinaryPath;
          // Derived from the SAME version name as the binary path above, via the
          // pin module, so the mount destination and the exec'd path can never
          // describe different places (the 2026-09-28 bug).
          pinnedContainerRoot = containerPinnedVersionRoot(versionDirName(pin.request.fullVersion) ?? "");
          pinnedHostBinaryPath = installed.hostBinaryPath;
          pinnedBrowserVersion = pin.request.fullVersion;
          pinnedDownloaded = installed.downloaded;
        }
        const session: Session = {
          sessionId,
          userId,
          profileDir: resolve(profileDir),
          proxyServerValue,
          cdp,
          cloneMode,
          pinnedRoot,
          pinnedBrowserPath,
          pinnedContainerRoot,
          pinnedHostBinaryPath,
          pinnedBrowserVersion,
          pinnedDownloaded,
          restoreLastSession,
          userAgent: userAgent || null,
          lang: lang || null,
          slots,
          chromeProfileNames,
          slotIndex,
          chromeProfileName,
          slotDir: slotDirFor(resolve(profileDir), slotIndex),
          cdpHostPort: null,
          proxyReachable: null,
          pid: null,
          containerName: null,
          port: null,
          slotContainers: new Map(),
          status: "starting",
          startedAt: Date.now(),
        };
        const container = await startInternal(session);
        const finalSession = registry.get(sessionId);
        json(res, 200, {
          ok: true,
          port: finalSession?.port ?? null,
          containerId: container,
          // TASK_119A A4 — the host-loopback port the clone's CDP endpoint is
          // published on, for lib/clone-hosted-launch.ts to inject through.
          cdpPort: finalSession?.cdpHostPort ?? null,
          // TASK_239 — null = direct session; false = the container could not
          // reach the configured proxy (the app persists it as an error).
          proxyReachable: finalSession?.proxyReachable ?? null,
          // TASK_135 §3 — what was ACTUALLY delivered, so the app can stamp
          // evidence on the job instead of echoing its own intent back at itself.
          pinnedBrowserVersion: finalSession?.pinnedBrowserVersion ?? null,
          pinnedDownloaded: finalSession?.pinnedDownloaded ?? false,
          restoreLastSession: finalSession?.restoreLastSession ?? false,
        });
        return;
      }
      if (url === "/sessions/prewarm") {
        // Phase B — keep N CDP-ready standby containers warm for a profileDir,
        // one per requested slot. Each is launched with its CDP port published
        // and swfwd already forwarding, so a real start adopts one instantly.
        // The caller passes the free slot indices (from flow_browser_slots), so
        // standbys always fill slots that are not currently in use.
        const prewarmSessionId = String(body.sessionId ?? "");
        const prewarmProfileDir = String(body.profileDir ?? "");
        const prewarmProxy = String(body.proxyServerValue ?? "");
        const prewarmStartUrl = String(body.startUrl ?? "");
        const requestedSlots = numSlots(body);
        const rawIndices = Array.isArray(body.slotIndices) ? body.slotIndices.map(Number) : [];
        const indices = (rawIndices.length > 0 ? rawIndices : Array.from({ length: requestedSlots }, (_, i) => i))
          .filter((n): n is number => Number.isInteger(n) && n >= 0 && n <= 63);
        const names = chromeProfileNamesFromBody(body, indices.length);
        if (!prewarmSessionId || !prewarmProfileDir) {
          json(res, 400, { error: "sessionId and profileDir are required" });
          return;
        }
        const resolvedDir = resolve(prewarmProfileDir);
        await mkdir(resolvedDir, { recursive: true }).catch(() => {});
        await Promise.all(
          indices.map(async (slot, i) => {
            try {
              await launchStandbySlot({
                prewarmSessionId,
                profileDir: resolvedDir,
                slotIndex: slot,
                chromeProfileName: names[i] ?? (slot === 0 ? "Default" : `Profile ${slot}`),
                proxyServerValue: prewarmProxy,
                startUrl: prewarmStartUrl,
              });
            } catch {
              // A single failed standby must not fail the whole prewarm call;
              // the next prewarm (or a cold start) retries that slot.
            }
          }),
        );
        const ready = [...standbySlots.values()]
          .filter((s) => resolve(s.profileDir) === resolvedDir)
          .sort((a, b) => a.slotIndex - b.slotIndex);
        json(res, 200, {
          ok: true,
          slots: ready.map((s) => ({ slot: s.slotIndex, port: s.port, cdpPort: s.cdpHostPort })),
        });
        return;
      }
      if (url === "/sessions/scale-down") {
        // Phase D — scale down idle pre-warmed containers beyond the standing
        // 3 for this profileDir, so the pool resolves back to 3 always-on.
        const scaleDownProfileDir = String(body.profileDir ?? "");
        const keepStanding = Math.max(1, Number(body.keepStanding ?? 3));
        if (!scaleDownProfileDir) {
          json(res, 400, { error: "profileDir is required" });
          return;
        }
        const result = await scaleDownIdleSessions(scaleDownProfileDir, keepStanding);
        json(res, 200, { ok: true, stopped: result.stopped, keepStanding });
        return;
      }
      if (url === "/sessions/stop" || url === "/sessions/kill") {
        await stopInternal(sessionId, url === "/sessions/kill");
        json(res, 200, { ok: true });
        return;
      }
      if (url === "/sessions/restart") {
        const entry = registry.get(sessionId);
        if (!entry) {
          json(res, 404, { error: "Session not running in this runtime" });
          return;
        }
        const profileDir = String(body.profileDir ?? entry.profileDir);
        const proxyServerValue = String(body.proxyServerValue ?? entry.proxyServerValue);
        await stopInternal(sessionId, false);
        await startInternal({
          ...entry,
          sessionId,
          profileDir,
          proxyServerValue,
          startedAt: Date.now(),
        });
        json(res, 200, {
          ok: true,
          port: registry.get(sessionId)?.port ?? null,
          // A restart re-allocates the CDP port (startInternal). Returning it
          // keeps a caller that holds the old value from injecting into a port
          // that is now someone else's session (or nothing at all).
          cdpPort: registry.get(sessionId)?.cdpHostPort ?? null,
          proxyReachable: registry.get(sessionId)?.proxyReachable ?? null,
        });
        return;
      }
    } catch (e) {
      const status = e instanceof ProfileLockError ? e.status : 500;
      json(res, status, { error: e instanceof Error ? e.message : "Unknown error" });
      return;
    }
  }
  json(res, 404, { error: "Not found" });
});

// Neko's real-time video/input stream is a WebSocket — proxy the upgrade the
// same way as the plain-HTTP path above, keyed by the same sessionId lookup.
server.on("upgrade", (req, socket, head) => {
  req.url = normalizeRequestUrl(req.url ?? "/");
  const url = (req.url ?? "/").split("?")[0];
  const port = sessionPortForProxyPath(url);
  if (port === null) {
    socket.destroy();
    return;
  }
  req.url = stripBrowserPrefix(req.url ?? "/");
  browserProxy.ws(req, socket, head, { target: `http://127.0.0.1:${port}` });
});

// Remove `spaceworker-browser-*` containers that this process does not know
// about. After a crash/restart the in-memory registry is empty, but the Docker
// daemon still has every container it launched running — holding ports and
// profile dirs. Reaping them on startup (and periodically) is what prevents
// the 11-hour orphans + `port is already allocated` + profile-lock collisions.
async function listRunningBrowserContainers(): Promise<string[]> {
  try {
    const out = await docker(
      "ps",
      "--format",
      "{{.Names}}",
      "--filter",
      "name=spaceworker-browser-",
    );
    return out
      .split("\n")
      .map((n) => n.trim())
      .filter((n) => n.startsWith("spaceworker-browser-"));
  } catch {
    return [];
  }
}

async function reapOrphanContainers(): Promise<number> {
  const names = await listRunningBrowserContainers();
  if (names.length === 0) return 0;
  const active = new Set<string>(protectedContainers);
  for (const session of registry.values()) {
    if (session.containerName) active.add(session.containerName);
    for (const info of session.slotContainers.values()) active.add(info.name);
  }
  for (const standby of standbySlots.values()) active.add(standby.containerName);
  let removed = 0;
  for (const name of names) {
    if (active.has(name)) continue;
    await docker("rm", "-f", name).catch(() => {});
    removed += 1;
  }
  if (removed > 0) {
    // eslint-disable-next-line no-console
    console.log(`reaped ${removed} orphan browser container(s)`);
  }
  return removed;
}

server.listen(PORT, HOST, () => {
  // eslint-disable-next-line no-console
  console.log(`browser subsystem listening on ${HOST}:${PORT}`);
  void reapOrphanContainers().catch(() => {});
  setInterval(() => void reapOrphanContainers().catch(() => {}), 60_000).unref();
});

// `docker run -d --rm` detaches containers into the Docker daemon's own
// process tree — they are NOT children of this node process, so a plain
// `systemctl stop`/`restart` (SIGTERM, no handler) previously killed this
// process while leaving every live Neko/Chrome container running, orphaned,
// still consuming exactly the RAM a stop is meant to free. This was already
// half-acknowledged in stopInternal's own comment ("a service restart kills
// every live container out from under this process") but nothing actually
// tore them down — confirmed missing 2026-09-05, added for the new admin
// Services-tab Stop control specifically, where "stop this to free memory"
// needs to actually free the memory, not just block new sessions.
async function shutdown(signal: string): Promise<void> {
  // eslint-disable-next-line no-console
  const containerNames = new Set<string>();
  for (const session of registry.values()) {
    if (session.containerName) containerNames.add(session.containerName);
    for (const info of session.slotContainers.values()) containerNames.add(info.name);
  }
  for (const standby of standbySlots.values()) containerNames.add(standby.containerName);
  // eslint-disable-next-line no-console
  console.log(`${signal} received — tearing down ${containerNames.size} tracked container(s)`);
  await egressIngress?.close().catch(() => {});
  await Promise.all(
    [...containerNames].map((name) => docker("rm", "-f", name).catch(() => {})),
  );
  await Promise.all(
    Array.from(registry.values()).map((s) =>
      releaseProfileLock(s.slotDir || s.profileDir, s.sessionId).catch(() => {}),
    ),
  );
  process.exit(0);
}
process.on("SIGTERM", () => void shutdown("SIGTERM"));
process.on("SIGINT", () => void shutdown("SIGINT"));
/**
 * SPIKE CHECKLIST (before relying on the Neko path — run on the VPS):
 *  1. `docker run -d --rm -p 32001:6080 -v <profile>:/home/user/chrome `
 *        -v /opt/spaceworker/browser-profiles/x:/home/neko/.config/chromium \
 *        ghcr.io/m1k1o/neko:chromium`
 *  2. Confirm the web client is reachable at http://127.0.0.1:32001/ and that
 *     mouse/keyboard input actually reaches the browser (WebRTC + input fwd).
 *  3. Confirm `NEKO_BROWSER_ARGS` (or the equivalent in the current Neko banner)
 *     actually applies `--proxy-server` inside the container.
 *  4. Confirm mounting a Task-6 profile dir under the container's user-data path
 *     makes the persisted profile load (cookies/sessions), and that two different
 *     users' sessions never mount the same directory or share a proxy credential.
 *  5. Confirm the WebSocket client path survives reverse-proxying at
 *     `${APP_BASE_URL}/browser/<sessionId>/` (nginx sessionId -> port mapping).
 * If any of these fail, swap buildPlaywrightVncArgs() for the Kasm/CDP fallback — only
 * this file needs to change; the rest of the feature is agnostic to it.
 */
