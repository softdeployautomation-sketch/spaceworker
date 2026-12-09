"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { Globe } from "lucide-react";
import { useConfirm } from "@/components/confirm-provider";
import { popoutHrefFor } from "@/lib/browser-popout";
// TASK_212 D2+D3 — the touch installer (cursor fix + injected bridges) and the
// shared mouse/keyboard controller moved to components/remote-viewer-controls
// so the pop-out tab reuses them without importing this whole panel.
import {
  RemoteViewerControls,
  installTouchControls,
} from "@/components/remote-viewer-controls";

type Session = {
  id: string;
  status: string;
  proxyMode: string;
  exitNodeId: string | null;
  // TASK_239 — the persisted verdict of the launch/switch IP check. Shown when
  // the live on-demand check has not run yet, so "no IP" is never silence.
  exitIpSnapshot: string | null;
  exitIpError: string | null;
  exitIpCheckedAt: string | null;
  exitIpPath: string | null;
  byoUser: string | null;
  startedAt: string | null;
  createdAt: string;
  // Carries Neko's ?usr=&pwd= auto-login query params (server-embedded — see
  // lib/browser-session-serialize.ts) so its own login screen never appears.
  connectUrl: string | null;
};

type Profile = {
  id: string;
  name: string;
  status: "idle" | "in_use";
  byoHost: string | null;
  byoPort: number | null;
  byoScheme: string | null;
  byoUser: string | null;
};

type ExitNode = { id: string; city: string; country: string; flag: string };

const STATUS_LABEL: Record<string, string> = {
  starting: "Starting",
  running: "Running",
  stopped: "Stopped",
  failed: "Failed",
};

function statusTone(status: string): string {
  if (status === "running")
    return "bg-emerald-100 text-emerald-700 dark:bg-emerald-900/40 dark:text-emerald-400";
  if (status === "starting")
    return "bg-amber-100 text-amber-700 dark:bg-amber-900/40 dark:text-amber-400";
  if (status === "failed")
    return "bg-red-100 text-red-700 dark:bg-red-900/40 dark:text-red-400";
  return "bg-zinc-100 text-zinc-600 dark:bg-zinc-800 dark:text-zinc-400";
}

export default function BrowserSessionPanel({
  entitled,
  directServerLocation,
  exitNodes,
  initialProfiles,
  initialSessions,
  initialProfileId = "",
}: {
  /** Server-computed `browser` entitlement (TASK_184 A6.3) — replaces `tier`. */
  entitled: boolean;
  /** Geolocation-resolved label for the direct-connection VPS IP (e.g. "USA · Virginia"). Falls back to "Direct connection". */
  directServerLocation: string;
  exitNodes: ExitNode[];
  initialProfiles: Profile[];
  initialSessions: Session[];
  /** Deep-link target from the Sessions tab; selects this profile when present. */
  initialProfileId?: string;
}) {
  const confirm = useConfirm();
  const [profiles, setProfiles] = useState<Profile[]>(initialProfiles);
  const [sessions, setSessions] = useState<Session[]>(initialSessions);

  // Default selection is derived once from the initial profiles list (server
  // props, never re-fetched wholesale after mount — only updated in place by
  // saveByo below) — computed directly in the initializer rather than synced
  // via an effect, so there's no "set state during an effect" render cascade.
  const initialPreset = useMemo(
    () =>
      initialProfiles.find((p) => p.id === initialProfileId) ??
      initialProfiles.find((p) => p.status === "idle") ??
      initialProfiles[0],
    [initialProfiles, initialProfileId]
  );

  const [selectedProfileId, setSelectedProfileId] = useState(
    () => initialPreset?.id ?? ""
  );
  const [proxyMode, setProxyMode] = useState<"free" | "byo">("free");
  // Defaults to DIRECT (the server's own IP). The free exit nodes are currently
  // down, and a flagged datacenter exit node is exactly what makes Xfinity /
  // Akamai answer "Access Denied" — a direct connection was live-verified to
  // load login.xfinity.com and outlook.live.com (owner report 2026-12-09).
  // Users can still pick a configured exit node explicitly when healthy.
  const [selectedNodeId, setSelectedNodeId] = useState("");
  const [starting, setStarting] = useState(false);
  const [startError, setStartError] = useState("");

  const [busyId, setBusyId] = useState<string | null>(null);
  // Per-session clipboard-bridge status text (noVNC has no auto clipboard).
  const [clipMsg, setClipMsg] = useState<Record<string, string>>({});
  const [ipResult, setIpResult] = useState<
    Record<string, { ip?: string; error?: string }>
  >({});
  // Location label is shown by default but can be hidden per-viewer's
  // preference — persisted so it stays hidden across reloads.
  const [showLocation, setShowLocation] = useState(true);
  useEffect(() => {
    try {
      const stored = localStorage.getItem("spaceworker-show-location");
      if (stored !== null) setShowLocation(stored === "true");
    } catch {
      /* localStorage unavailable — default stays visible */
    }
  }, []);
  function toggleShowLocation() {
    setShowLocation((prev) => {
      const next = !prev;
      try {
        localStorage.setItem("spaceworker-show-location", String(next));
      } catch {
        /* ignore */
      }
      return next;
    });
  }

  // TASK_208 S2 / TASK_212 D2 — per-session iframe refs so the shared
  // controls (components/remote-viewer-controls) can reach each Neko frame's
  // injected __swKey/__swMouse bridges. The touch-device detection, modifier
  // state and key forwarding all live in that shared component now (also used
  // by the pop-out tab) — this panel only supplies the frame handle.
  const frameRefs = useRef<Record<string, HTMLIFrameElement | null>>({});

  // First-time users have no profile yet — rather than sending them to a
  // separate Browser Profiles tab before they can do anything, silently
  // create one default profile so the launcher is immediately usable.
  // Initial state is derived from whether the SERVER already saw zero profiles,
  // so the very first paint (before this effect has run) shows "setting up"
  // rather than the unrelated "all profiles busy" message.
  const [creatingDefaultProfile, setCreatingDefaultProfile] = useState(
    () => initialProfiles.length === 0
  );
  const [defaultProfileError, setDefaultProfileError] = useState("");
  const defaultProfileAttemptedRef = useRef(false);
  useEffect(() => {
    if (profiles.length > 0 || defaultProfileAttemptedRef.current) return;
    defaultProfileAttemptedRef.current = true;
    setCreatingDefaultProfile(true);
    fetch("/api/browser-profiles", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "My Browser" }),
    })
      .then(async (res) => {
        const data = await res.json().catch(() => ({}));
        if (res.ok) {
          setProfiles((prev) => [...prev, data]);
          pickByoProfile(data.id);
          setSelectedProfileId(data.id);
          return;
        }
        // Create can fail on the name-uniqueness constraint if another tab (or
        // React Strict Mode's dev double-invoke) already created it — re-fetch
        // rather than trusting the failure, so the user isn't stuck behind a
        // stale error when a usable profile already exists.
        const list = await fetch("/api/browser-profiles")
          .then((r) => (r.ok ? r.json() : []))
          .catch(() => []);
        if (Array.isArray(list) && list.length > 0) {
          setProfiles(list);
          return;
        }
        setDefaultProfileError(data.error ?? "Couldn't create a browser profile.");
      })
      .catch(() => setDefaultProfileError("Network error while creating a browser profile."))
      .finally(() => setCreatingDefaultProfile(false));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [profiles.length]);

  const [byoProfileId, setByoProfileId] = useState(
    () => initialPreset?.id ?? ""
  );
  const [byoHost, setByoHost] = useState(() => initialPreset?.byoHost ?? "");
  const [byoPort, setByoPort] = useState(() =>
    initialPreset?.byoPort ? String(initialPreset.byoPort) : ""
  );
  const [byoScheme, setByoScheme] = useState(
    () => initialPreset?.byoScheme ?? "http"
  );
  const [byoUser, setByoUser] = useState(() => initialPreset?.byoUser ?? "");
  const [byoPass, setByoPass] = useState("");
  const [byoSaving, setByoSaving] = useState(false);
  const [byoTesting, setByoTesting] = useState(false);
  const [byoMessage, setByoMessage] = useState("");
  const [byoError, setByoError] = useState("");

  const idleProfiles = useMemo(
    () => profiles.filter((p) => p.status === "idle"),
    [profiles]
  );

  // Keeps the picker's selection valid as `profiles` gets refreshed (after
  // starting a session, the just-used profile drops out of idleProfiles;
  // after stopping one, it reappears) — auto-advances to the next available
  // profile instead of leaving a stale/cleared selection the user has to
  // manually re-pick every time.
  useEffect(() => {
    if (selectedProfileId && idleProfiles.some((p) => p.id === selectedProfileId)) return;
    setSelectedProfileId(idleProfiles[0]?.id ?? "");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [idleProfiles]);

  const refresh = useCallback(async () => {
    try {
      const res = await fetch("/api/browser-sessions");
      if (!res.ok) return;
      const data = (await res.json()) as Session[];
      setSessions(data);
    } catch {
      /* transient — ignore, user can refresh */
    }
  }, []);

  // Starting a session flips its profile to "in_use" server-side, and
  // stopping one flips it back to "idle" — but refresh() above only ever
  // re-fetched sessions, never profiles, so this component's own `profiles`
  // state (and therefore idleProfiles) went stale the moment either
  // happened. A profile that just freed up after Stop stayed invisible in
  // the picker until a full page reload re-fetched fresh initial data —
  // exactly the "keeps asking to select a profile / needs a reload" bug.
  const refreshProfiles = useCallback(async () => {
    try {
      const res = await fetch("/api/browser-profiles");
      if (!res.ok) return;
      const data = (await res.json()) as Profile[];
      setProfiles(data);
    } catch {
      /* transient — ignore, user can refresh */
    }
  }, []);

  const hasActive = sessions.some(
    (s) => s.status === "starting" || s.status === "running"
  );
  useEffect(() => {
    refresh();
    const t = setInterval(refresh, 15_000);
    return () => clearInterval(t);
  }, [refresh, hasActive]);

  // Neko's own connect handshake (WebSocket + WebRTC ICE) takes a few seconds
  // even once the container is confirmed "running" — showing its raw branded
  // "connecting" splash for that window is confusing (looks stuck) and leaks
  // an unrelated product's UI into ours. Load the iframe immediately in the
  // background regardless (so it isn't wasted time), but cover it with our
  // own placeholder until this grace window elapses, then reveal the real
  // stream. Not a true readiness signal (Neko doesn't expose one to embed) —
  // a fixed delay tuned to real observed connect time after the WebRTC fix.
  const [readyIds, setReadyIds] = useState<Set<string>>(new Set());
  // "Open in new tab" used to leave the embedded iframe's own connection alive
  // too, so the session ended up with two independent live viewer connections
  // fighting over the same remote desktop (double the WebRTC/render overhead,
  // and confusing input focus). Tracking this per-session-id stops the
  // embedded iframe once a session has been popped out into its own tab.
  const [poppedOutIds, setPoppedOutIds] = useState<Set<string>>(new Set());
  const readyTimers = useRef<Record<string, ReturnType<typeof setTimeout>>>({});
  useEffect(() => {
    for (const s of sessions) {
      if (s.status === "running" && s.connectUrl && !readyIds.has(s.id) && !readyTimers.current[s.id]) {
        readyTimers.current[s.id] = setTimeout(() => {
          setReadyIds((prev) => new Set(prev).add(s.id));
          delete readyTimers.current[s.id];
        }, 6000);
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessions]);
  useEffect(() => {
    const timers = readyTimers.current;
    return () => {
      Object.values(timers).forEach(clearTimeout);
    };
  }, []);

  async function start() {
    setStartError("");
    if (!selectedProfileId) {
      setStartError("Choose a profile to launch.");
      return;
    }
    // No exit nodes configured, or none picked — fall through to a direct
    // connection (server's own IP) rather than blocking launch entirely.
    setStarting(true);
    try {
      const res = await fetch("/api/browser-sessions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          profileId: selectedProfileId,
          proxyMode,
          exitNodeId: proxyMode === "free" ? selectedNodeId : undefined,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setStartError(
          typeof data.error === "string" ? data.error : "Failed to start session"
        );
        return;
      }
      await Promise.all([refresh(), refreshProfiles()]);
    } catch {
      setStartError("Network error — please try again");
    } finally {
      setStarting(false);
    }
  }

  async function stop(session: Session) {
    setBusyId(session.id);
    try {
      await fetch(`/api/browser-sessions/${session.id}`, { method: "DELETE" });
      await Promise.all([refresh(), refreshProfiles()]);
    } finally {
      setBusyId(null);
    }
  }

  async function checkIp(sessionId: string) {
    setIpResult((prev) => ({ ...prev, [sessionId]: {} }));
    try {
      const res = await fetch(`/api/browser-sessions/${sessionId}/ip`);
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.ip) {
        setIpResult((prev) => ({ ...prev, [sessionId]: { ip: data.ip } }));
      } else {
        setIpResult((prev) => ({
          ...prev,
          [sessionId]: {
            error: typeof data.error === "string" ? data.error : "Check failed",
          },
        }));
      }
    } catch {
      setIpResult((prev) => ({ ...prev, [sessionId]: { error: "Network error" } }));
    }
  }

  function setClip(sessionId: string, msg: string) {
    setClipMsg((prev) => ({ ...prev, [sessionId]: msg }));
  }

  // Local -> remote: read the user's clipboard (falling back to a prompt when
  // the browser blocks programmatic read), put it on the remote X clipboard,
  // then deliver Ctrl+V so it lands in the focused remote page.
  async function pasteToBrowser(sessionId: string) {
    setClip(sessionId, "Sending…");
    let text = "";
    try {
      text = await navigator.clipboard.readText();
    } catch {
      /* clipboard read blocked — fall back to a prompt */
    }
    if (!text) {
      text = window.prompt("Paste the text to send to the browser:") ?? "";
    }
    if (!text) {
      setClip(sessionId, "");
      return;
    }
    try {
      const res = await fetch(`/api/browser-sessions/${sessionId}/clipboard`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text, paste: true }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setClip(
          sessionId,
          typeof data.error === "string" ? data.error : "Paste failed"
        );
        return;
      }
      setClip(sessionId, "Pasted into the browser");
    } catch {
      setClip(sessionId, "Paste failed");
    }
  }

  // Remote -> local: copy text inside the remote page (Ctrl+C), then this reads
  // the remote X clipboard and writes it into the user's real clipboard.
  async function copyFromBrowser(sessionId: string) {
    setClip(sessionId, "Reading…");
    try {
      const res = await fetch(`/api/browser-sessions/${sessionId}/clipboard`);
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setClip(
          sessionId,
          typeof data.error === "string" ? data.error : "Copy failed"
        );
        return;
      }
      const text = typeof data.text === "string" ? data.text : "";
      if (!text) {
        setClip(sessionId, "Browser clipboard is empty — copy something in the remote first");
        return;
      }
      try {
        await navigator.clipboard.writeText(text);
        setClip(sessionId, "Copied to your clipboard");
      } catch {
        window.prompt("Copy this text:", text);
        setClip(sessionId, "Shown for manual copy");
      }
    } catch {
      setClip(sessionId, "Copy failed");
    }
  }

  async function switchLocation(sessionId: string, nodeId: string) {
    setBusyId(sessionId);
    setStartError("");
    try {
      const res = await fetch(`/api/browser-sessions/${sessionId}/switch`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ exitNodeId: nodeId }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setStartError(
          typeof data.error === "string"
            ? data.error
            : "Failed to switch location"
        );
        return;
      }
      await Promise.all([refresh(), checkIp(sessionId)]);
    } catch {
      setStartError("Network error — could not switch location");
    } finally {
      setBusyId(null);
    }
  }

  async function testByo() {
    setByoTesting(true);
    setByoError("");
    setByoMessage("");
    try {
      const res = await fetch("/api/browser-sessions/byo-test", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          host: byoHost.trim(),
          port: Number(byoPort),
          scheme: byoScheme,
          username: byoUser.trim(),
          password: byoPass,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (data.ok && data.ip) {
        setByoMessage(`Connected — your IP via this proxy is ${data.ip}.`);
      } else {
        setByoError(
          typeof data.error === "string" ? data.error : "Test-connect failed"
        );
      }
    } catch {
      setByoError("Network error — could not test the proxy");
    } finally {
      setByoTesting(false);
    }
  }

  async function saveByo() {
    setByoSaving(true);
    setByoError("");
    setByoMessage("");
    try {
      const res = await fetch(`/api/browser-profiles/${byoProfileId}/byo-proxy`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          host: byoHost.trim(),
          port: Number(byoPort),
          scheme: byoScheme,
          username: byoUser.trim(),
          password: byoPass,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setByoError(typeof data.error === "string" ? data.error : "Failed to save");
        return;
      }
      setByoMessage("BYO proxy saved to this profile.");
      setByoPass("");
      setProfiles((prev) =>
        prev.map((p) =>
          p.id === byoProfileId
            ? {
                ...p,
                byoHost: data.byoProxyHost ?? null,
                byoPort: data.byoProxyPort ?? null,
                byoScheme: data.byoProxyScheme ?? null,
                byoUser: data.byoProxyUsername ?? null,
              }
            : p
        )
      );
    } catch {
      setByoError("Network error — could not save");
    } finally {
      setByoSaving(false);
    }
  }

  function pickByoProfile(profileId: string) {
    setByoProfileId(profileId);
    const p = profiles.find((x) => x.id === profileId);
    setByoHost(p?.byoHost ?? "");
    setByoPort(p?.byoPort ? String(p.byoPort) : "");
    setByoScheme(p?.byoScheme ?? "http");
    setByoUser(p?.byoUser ?? "");
    setByoPass("");
    setByoMessage("");
    setByoError("");
  }

  return (
    <div>
      {/* Window chrome: a real OS-style title bar (macOS/Linux traffic-light
          dots) framing the whole panel — this "window" holds the actual
          browser session, so it earns the chrome literally, not decoratively. */}
      <div className="overflow-hidden rounded-2xl border border-border bg-bg-elevated shadow-[0_40px_90px_-30px_rgba(0,0,0,0.35)] dark:shadow-[0_40px_90px_-30px_rgba(0,0,0,0.7)]">
        <div className="flex items-center gap-2.5 border-b border-border bg-bg px-4 py-2.5">
          <span className="h-2.5 w-2.5 rounded-full bg-[#ef4444]/70" />
          <span className="h-2.5 w-2.5 rounded-full bg-[#eab308]/70" />
          <span className="h-2.5 w-2.5 rounded-full bg-[#22c55e]/70" />
          <span className="ml-2 font-display text-[13px] font-semibold text-fg">
            Browser
          </span>
          <span className="ml-auto hidden text-[11px] text-fg-muted sm:inline">
            Saved in the cloud — always on
          </span>
        </div>

        <div className="bg-[radial-gradient(60%_60%_at_50%_22%,rgba(184,114,26,0.08),transparent_60%)] bg-bg p-4 sm:p-6 dark:bg-[radial-gradient(60%_60%_at_50%_22%,rgba(234,165,61,0.10),transparent_60%),var(--bg)]">

      {/* TASK_184 A6.3 — the `tier` prop is gone: `entitled` (the `browser`
          key) decides. The shared lock card renders on the PAGE above; inside
          this panel history stays visible and only the launcher is gated. */}
      {(
        <>
          {/* --- Session launcher (entitled only) --- */}
          {entitled && (
          <div className="mx-auto mt-6 max-w-3xl rounded-xl border border-border bg-bg-elevated/80 p-6">
            <div className="text-center">
              <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl border border-border bg-bg">
                <Globe
                  className="h-7 w-7 text-brand-600 dark:text-brand-400"
                  strokeWidth={1.8}
                  aria-hidden="true"
                />
              </div>
              <h2 className="mt-4 font-display text-xl font-bold text-fg">
                Start your private browser
              </h2>
              <p className="mt-1 text-[13.5px] leading-relaxed text-fg-muted">
                Pick a profile and a location — your Chrome keeps running in
                the cloud even after you close this window.
              </p>
            </div>
            {creatingDefaultProfile ? (
              <p className="mt-3 text-sm text-zinc-500 dark:text-zinc-400">
                Setting up your browser profile…
              </p>
            ) : defaultProfileError ? (
              <p className="mt-3 text-sm text-red-600 dark:text-red-400">
                {defaultProfileError}
              </p>
            ) : idleProfiles.length === 0 ? (
              <p className="mt-3 text-sm text-zinc-500 dark:text-zinc-400">
                All your browser profiles are currently in use by another
                session. Stop one below to free it up, or create another in
                the Browser Profiles tab.
              </p>
            ) : (
              <>
                <div className="mt-4 grid gap-4 sm:grid-cols-2">
                  <label className="flex flex-col gap-1 text-sm font-medium">
                    Profile
                    <select
                      value={selectedProfileId}
                      onChange={(e) => setSelectedProfileId(e.target.value)}
                      className="rounded-lg border border-zinc-300 bg-white px-3 py-2 text-sm font-normal outline-none focus:border-zinc-500 dark:border-zinc-700 dark:bg-zinc-950"
                    >
                      {idleProfiles.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name}
                          {p.byoHost ? " (BYO proxy set)" : ""}
                        </option>
                      ))}
                    </select>
                  </label>

                  <label className="flex flex-col gap-1 text-sm font-medium">
                    Route
                    <select
                      value={proxyMode}
                      onChange={(e) =>
                        setProxyMode(e.target.value === "byo" ? "byo" : "free")
                      }
                      className="rounded-lg border border-zinc-300 bg-white px-3 py-2 text-sm font-normal outline-none focus:border-zinc-500 dark:border-zinc-700 dark:bg-zinc-950"
                    >
                      <option value="free">SpaceWorker node (premium)</option>
                      <option value="byo">BYO proxy (this profile)</option>
                    </select>
                  </label>
                </div>

                {proxyMode === "free" && exitNodes.length > 0 && (
                  <label className="mt-4 flex flex-col gap-1 text-sm font-medium">
                    Exit location
                    <select
                      value={selectedNodeId}
                      onChange={(e) => setSelectedNodeId(e.target.value)}
                      className="rounded-lg border border-zinc-300 bg-white px-3 py-2 text-sm font-normal outline-none focus:border-zinc-500 dark:border-zinc-700 dark:bg-zinc-950"
                    >
                      <option value="">Direct ({directServerLocation || "server IP"}) — no location filtering</option>
                      {exitNodes.map((n) => (
                        <option key={n.id} value={n.id}>
                          {n.flag} {n.city}, {n.country}
                        </option>
                      ))}
                    </select>
                  </label>
                )}

                {proxyMode === "free" && exitNodes.length === 0 && (
                  <p className="mt-4 text-xs text-zinc-500 dark:text-zinc-400">
                    No exit locations configured yet — this session will use a
                    direct connection (the server&apos;s own IP).
                  </p>
                )}

                {proxyMode === "byo" && (
                  <p className="mt-4 text-xs text-zinc-500 dark:text-zinc-400">
                    Uses the BYO proxy saved to the selected profile (below).
                  </p>
                )}

                {startError && (
                  <p className="mt-3 text-sm text-red-600 dark:text-red-400">
                    {startError}
                  </p>
                )}

                <button
                  type="button"
                  onClick={start}
                  disabled={starting}
                  className="mt-5 rounded-lg bg-zinc-900 px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-zinc-700 disabled:opacity-50 dark:bg-zinc-50 dark:text-zinc-900 dark:hover:bg-zinc-300"
                >
                  {starting ? "Starting…" : "Launch browser"}
                </button>
              </>
            )}
          </div>
          )}

          {/* --- Sessions list --- */}
          <div className="mt-8">
            <div className="flex items-center justify-between">
              <h2 className="text-lg font-semibold">Sessions</h2>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={toggleShowLocation}
                  className="rounded-lg border border-zinc-300 px-3 py-1.5 text-sm font-medium text-zinc-600 transition-colors hover:bg-zinc-100 dark:border-zinc-700 dark:text-zinc-400 dark:hover:bg-zinc-800"
                >
                  {showLocation ? "Hide location" : "Show location"}
                </button>
                <button
                  type="button"
                  onClick={refresh}
                  className="rounded-lg border border-zinc-300 px-3 py-1.5 text-sm font-medium text-zinc-600 transition-colors hover:bg-zinc-100 dark:border-zinc-700 dark:text-zinc-400 dark:hover:bg-zinc-800"
                >
                  Refresh
                </button>
              </div>
            </div>

            {sessions.length === 0 ? (
              <div className="mt-4 rounded-xl border border-dashed border-zinc-300 p-10 text-center dark:border-zinc-700">
                <p className="text-sm text-zinc-500 dark:text-zinc-400">
                  No sessions yet. Launch one above.
                </p>
              </div>
            ) : (
              <div className="mt-4 space-y-4">
                {sessions.map((s) => {
                  const ip = ipResult[s.id];
                  const free =
                    s.proxyMode === "free" &&
                    (s.status === "running" || s.status === "starting");
                  return (
                    <div
                      key={s.id}
                      className="rounded-xl border border-zinc-200 bg-white p-5 shadow-sm dark:border-zinc-800 dark:bg-zinc-900"
                    >
                      <div className="flex items-center justify-between">
                        <div className="flex items-center gap-3">
                          <span
                            className={`rounded-full px-2 py-0.5 text-xs font-medium ${statusTone(s.status)}`}
                          >
                            {STATUS_LABEL[s.status] ?? s.status}
                          </span>
                          {showLocation && (
                            <span className="text-sm text-zinc-500 dark:text-zinc-400">
                              {s.proxyMode === "free"
                                ? s.exitNodeId
                                  ? `SpaceWorker · ${s.exitNodeId.toUpperCase()}`
                                  : directServerLocation || "Direct connection"
                                : "BYO proxy"}
                            </span>
                          )}
                        </div>
                        <div className="flex items-center gap-2">
                          {s.status === "running" && (
                            <>
                              <button
                                type="button"
                                onClick={() => checkIp(s.id)}
                                className="rounded-lg border border-zinc-300 px-3 py-1.5 text-xs font-medium text-zinc-600 transition-colors hover:bg-zinc-100 dark:border-zinc-700 dark:text-zinc-400 dark:hover:bg-zinc-800"
                              >
                                Check IP
                              </button>
                              {free && (
                                <select
                                  value={s.exitNodeId ?? ""}
                                  onChange={(e) =>
                                    switchLocation(s.id, e.target.value)
                                  }
                                  disabled={busyId === s.id}
                                  className="rounded-lg border border-zinc-300 bg-white px-2 py-1.5 text-xs font-medium outline-none focus:border-zinc-500 dark:border-zinc-700 dark:bg-zinc-950"
                                >
                                  <option value="">Switch location…</option>
                                  {exitNodes.map((n) => (
                                    <option key={n.id} value={n.id}>
                                      {n.flag} {n.city}
                                    </option>
                                  ))}
                                </select>
                              )}
                            </>
                          )}
                          {(s.status === "running" || s.status === "starting") && (
                            <button
                              type="button"
                              onClick={() => stop(s)}
                              disabled={busyId === s.id}
                              className="rounded-lg bg-red-600 px-3 py-1.5 text-xs font-medium text-white transition-colors hover:bg-red-500 disabled:opacity-50"
                            >
                              {busyId === s.id ? "Stopping…" : "Stop"}
                            </button>
                          )}
                          {(s.status === "stopped" || s.status === "failed") && (
                            <button
                              type="button"
                              onClick={() => {
                                void (async () => {
                                  if (await confirm({
                                    title: "Remove this session?",
                                    description: "This removes it from your history.",
                                    confirmLabel: "Remove",
                                  })) void stop(s);
                                })();
                              }}
                              disabled={busyId === s.id}
                              className="rounded-lg border border-border px-3 py-1.5 text-xs font-medium text-fg-muted transition-colors hover:bg-black/5 hover:text-red-500 disabled:opacity-50 dark:hover:bg-white/5"
                            >
                              {busyId === s.id ? "Deleting…" : "Delete"}
                            </button>
                          )}
                        </div>
                      </div>

                      {(ip?.ip || (!ip && s.exitIpSnapshot && !s.exitIpError)) && (
                        <p className="mt-3 text-sm text-emerald-600 dark:text-emerald-400">
                          IP via{" "}
                          {s.proxyMode === "free" ? "exit node" : "BYO proxy"}:{" "}
                          <span className="font-mono">{ip?.ip ?? s.exitIpSnapshot}</span>
                          {!ip && s.exitIpPath ? (
                            <span className="ml-2 text-xs text-zinc-500 dark:text-zinc-400">
                              ({s.exitIpPath} path)
                            </span>
                          ) : null}
                        </p>
                      )}
                      {(ip?.error || (!ip && s.exitIpError)) && (
                        <p className="mt-3 text-sm text-red-600 dark:text-red-400">
                          IP check failed: {ip?.error ?? s.exitIpError}
                        </p>
                      )}

                      {free && (
                        <p className="mt-2 text-xs text-zinc-500 dark:text-zinc-400">
                          Location: {s.exitNodeId?.toUpperCase() ?? "—"}. Switching
                          drops and restarts the session&apos;s routing.
                        </p>
                      )}

                      {s.status === "running" && s.connectUrl && (
                        <>
                          <div className="mt-3 flex justify-end">
                            {!poppedOutIds.has(s.id) && (
                              <button
                                type="button"
                                onClick={() => {
                                  // TASK_212 D3 — open OUR wrapper tab (which
                                  // re-mints the connectUrl server-side after
                                  // auth/ownership checks and renders the mouse
                                  // + keyboard controls around the stream)
                                  // instead of the bare Neko URL, which carried
                                  // no SpaceWorker chrome at all.
                                  window.open(
                                    popoutHrefFor(s.id),
                                    "_blank",
                                    "noopener,noreferrer"
                                  );
                                  // Stop the embedded connection now that a separate tab
                                  // owns it — otherwise both stay live and fight over the
                                  // same remote desktop.
                                  setPoppedOutIds((prev) => new Set(prev).add(s.id));
                                }}
                                className="rounded-lg border border-zinc-300 px-3 py-1.5 text-xs font-medium text-zinc-600 transition-colors hover:bg-zinc-100 dark:border-zinc-700 dark:text-zinc-400 dark:hover:bg-zinc-800"
                              >
                                Open in new tab ↗
                              </button>
                            )}
                          </div>
                          {poppedOutIds.has(s.id) ? (
                            <div className="mt-2 flex aspect-video w-full flex-col items-center justify-center gap-3 rounded-lg border border-dashed border-zinc-300 bg-bg text-center dark:border-zinc-700">
                              <p className="max-w-xs text-sm text-fg-muted">
                                This session is open in its own tab — the embedded
                                view is paused so only one connection controls the
                                browser at a time.
                              </p>
                              <button
                                type="button"
                                onClick={() =>
                                  setPoppedOutIds((prev) => {
                                    const next = new Set(prev);
                                    next.delete(s.id);
                                    return next;
                                  })
                                }
                                className="rounded-lg border border-zinc-300 px-3 py-1.5 text-xs font-medium text-zinc-600 transition-colors hover:bg-zinc-100 dark:border-zinc-700 dark:text-zinc-400 dark:hover:bg-zinc-800"
                              >
                                Reconnect here instead
                              </button>
                            </div>
                          ) : (
                            <>
                            {/* Clipboard bridge: noVNC has no auto clipboard, so
                                these move text across the boundary through the
                                container's X clipboard (xclip). */}
                            <div className="mt-2 flex flex-wrap items-center gap-2">
                              <button
                                type="button"
                                onClick={() => pasteToBrowser(s.id)}
                                className="rounded-lg border border-zinc-300 px-3 py-1.5 text-xs font-medium text-zinc-600 transition-colors hover:bg-zinc-100 dark:border-zinc-700 dark:text-zinc-400 dark:hover:bg-zinc-800"
                              >
                                Paste → browser
                              </button>
                              <button
                                type="button"
                                onClick={() => copyFromBrowser(s.id)}
                                className="rounded-lg border border-zinc-300 px-3 py-1.5 text-xs font-medium text-zinc-600 transition-colors hover:bg-zinc-100 dark:border-zinc-700 dark:text-zinc-400 dark:hover:bg-zinc-800"
                              >
                                Copy ← browser
                              </button>
                              {clipMsg[s.id] ? (
                                <span className="text-xs text-zinc-500 dark:text-zinc-400">
                                  {clipMsg[s.id]}
                                </span>
                              ) : (
                                <span className="text-xs text-zinc-400 dark:text-zinc-500">
                                  Copy inside the remote, then “Copy ← browser”.
                                </span>
                              )}
                            </div>
                            <div className="relative mt-2 aspect-video w-full overflow-hidden rounded-lg border border-zinc-200 bg-black dark:border-zinc-800">
                              <iframe
                                ref={(el) => {
                                  frameRefs.current[s.id] = el;
                                }}
                                src={s.connectUrl}
                                title="Private browser session"
                                allow="clipboard-read; clipboard-write; autoplay; fullscreen"
                                className="h-full w-full border-0"
                                onLoad={installTouchControls}
                              />
                              {!readyIds.has(s.id) && (
                                // TASK_212 D1 — pointer-events-none: this overlay
                                // used to eat the mouse for the whole 6s grace
                                // window (opaque, inset-0, default pointer-events)
                                // — the owner's "first screen doesn't let the
                                // user use the mouse". The iframe below is already
                                // loaded and interactive (see the readyIds comment
                                // above), so the overlay is visual only: clicks
                                // and moves pass straight through to the remote
                                // desktop while it shows.
                                <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-3 bg-black">
                                  <div className="h-8 w-8 animate-spin rounded-full border-2 border-zinc-700 border-t-white" />
                                  <p className="text-sm text-zinc-400">
                                    Connecting your browser…
                                  </p>
                                </div>
                              )}
                            </div>
                            {/* TASK_208 S2 / TASK_212 D2 / TASK_216 — the
                                shared mouse+keyboard controller, ALWAYS
                                rendered (collapsed by default — the old
                                touchUi gate unmounted it on desktop, TASK_216
                                D3). Lives in components/remote-viewer-controls
                                so the pop-out tab carries the exact same
                                controls. */}
                            <RemoteViewerControls
                              getFrame={() => frameRefs.current[s.id] ?? null}
                            />
                            </>
                          )}
                        </>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
{/* --- BYO proxy form --- */}
          {profiles.length > 0 && (
            <div className="mt-8 max-w-3xl rounded-xl border border-zinc-200 bg-white p-5 shadow-sm dark:border-zinc-800 dark:bg-zinc-900">
              <h2 className="text-base font-semibold">
                Bring-your-own proxy (optional)
              </h2>
              <p className="mt-1 text-sm text-zinc-500 dark:text-zinc-400">
                Route a profile&apos;s sessions through your own proxy/VPN
                credentials. Test-connect before use — a faulty route is caught
                here, not silently trusted in-session.
              </p>

              <label className="mt-4 flex flex-col gap-1 text-sm font-medium">
                Profile
                <select
                  value={byoProfileId}
                  onChange={(e) => pickByoProfile(e.target.value)}
                  className="rounded-lg border border-zinc-300 bg-white px-3 py-2 text-sm font-normal outline-none focus:border-zinc-500 dark:border-zinc-700 dark:bg-zinc-950"
                >
                  {profiles.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
              </label>

              <div className="mt-4 grid gap-4 sm:grid-cols-3">
                <label className="flex flex-col gap-1 text-sm font-medium">
                  Host
                  <input
                    type="text"
                    value={byoHost}
                    onChange={(e) => setByoHost(e.target.value)}
                    placeholder="proxy.example.com"
                    className="rounded-lg border border-zinc-300 bg-white px-3 py-2 text-sm font-normal outline-none focus:border-zinc-500 dark:border-zinc-700 dark:bg-zinc-950"
                  />
                </label>
                <label className="flex flex-col gap-1 text-sm font-medium">
                  Port
                  <input
                    type="number"
                    value={byoPort}
                    onChange={(e) => setByoPort(e.target.value)}
                    placeholder="3128"
                    className="rounded-lg border border-zinc-300 bg-white px-3 py-2 text-sm font-normal outline-none focus:border-zinc-500 dark:border-zinc-700 dark:bg-zinc-950"
                  />
                </label>
                <label className="flex flex-col gap-1 text-sm font-medium">
                  Protocol
                  <select
                    value={byoScheme}
                    onChange={(e) => setByoScheme(e.target.value)}
                    className="rounded-lg border border-zinc-300 bg-white px-3 py-2 text-sm font-normal outline-none focus:border-zinc-500 dark:border-zinc-700 dark:bg-zinc-950"
                  >
                    <option value="http">HTTP</option>
                    <option value="https">HTTPS</option>
                    <option value="socks5">SOCKS5</option>
                    <option value="socks5h">SOCKS5h</option>
                  </select>
                </label>
              </div>

              <div className="mt-4 grid gap-4 sm:grid-cols-2">
                <label className="flex flex-col gap-1 text-sm font-medium">
                  Username (optional)
                  <input
                    type="text"
                    value={byoUser}
                    onChange={(e) => setByoUser(e.target.value)}
                    autoComplete="off"
                    className="rounded-lg border border-zinc-300 bg-white px-3 py-2 text-sm font-normal outline-none focus:border-zinc-500 dark:border-zinc-700 dark:bg-zinc-950"
                  />
                </label>
                <label className="flex flex-col gap-1 text-sm font-medium">
                  Password
                  <input
                    type="password"
                    value={byoPass}
                    onChange={(e) => setByoPass(e.target.value)}
                    placeholder="Leave blank to keep current"
                    autoComplete="new-password"
                    className="rounded-lg border border-zinc-300 bg-white px-3 py-2 text-sm font-normal outline-none focus:border-zinc-500 dark:border-zinc-700 dark:bg-zinc-950"
                  />
                </label>
              </div>

              {byoMessage && (
                <p className="mt-3 text-sm text-emerald-600 dark:text-emerald-400">
                  {byoMessage}
                </p>
              )}
              {byoError && (
                <p className="mt-3 text-sm text-red-600 dark:text-red-400">
                  {byoError}
                </p>
              )}

              <div className="mt-5 flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={saveByo}
                  disabled={byoSaving || !byoProfileId}
                  className="rounded-lg bg-zinc-900 px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-zinc-700 disabled:opacity-50 dark:bg-zinc-50 dark:text-zinc-900 dark:hover:bg-zinc-300"
                >
                  {byoSaving ? "Saving…" : "Save proxy"}
                </button>
                <button
                  type="button"
                  onClick={testByo}
                  disabled={byoTesting || !byoProfileId}
                  className="rounded-lg border border-zinc-300 px-4 py-2 text-sm font-medium text-zinc-600 transition-colors hover:bg-zinc-100 disabled:opacity-50 dark:border-zinc-700 dark:text-zinc-400 dark:hover:bg-zinc-800"
                >
                  {byoTesting ? "Testing…" : "Test connect"}
                </button>
              </div>
            </div>
          )}
        </>
      )}
        </div>
      </div>
    </div>
  );
}
