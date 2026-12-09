import "server-only";

const APP_BASE_URL = process.env.APP_BASE_URL ?? "http://localhost:3400";

/**
 * The public connect URL the dashboard panel iframes. Deploy-side (nginx/VPS)
 * reverse-proxies `${APP_BASE_URL}/browser/<sessionId>/` — WebSocket upgrade
 * included — to the session's noVNC container port (see browser-server/README.md).
 *
 * noVNC's HTML client is served at `vnc.html` inside the container. The deployed
 * client is noVNC 1.0.0 (Ubuntu Jammy apt), whose `app/ui.js` builds the socket
 * URL as `ws(s)://host:port/` + `path` — so `path` MUST NOT begin with a slash
 * and MUST name the websockify endpoint. The old `path=/browser/<id>/` therefore
 * became `//browser/<id>/`, which browser-server's `/browser/` prefix matcher
 * rejected with a 404 → the UI showed "Failed to connect" (2026-12-03).
 * `autoconnect` skips the client's own Connect button; `reconnect` survives a
 * transient drop without a manual reload.
 *
 * `resize=scale` is required: noVNC 1.0.0 defaults `resize` to `off`
 * (app/ui.js:164), so the 1920x1080 framebuffer is drawn at native size and
 * cropped inside the smaller panel/pop-out iframe (owner report 2026-12-03,
 * "too zoomed"). `scale` sets `scaleViewport = true` and CSS-scales the whole
 * desktop to fit. `remote` (SetDesktopSize/RandR) is avoided — Xvfb/x11vnc
 * resizing is less reliable than client-side scaling.
 */
export function connectUrlFor(sessionId: string, _nekoPassword?: string | null): string {
  return `${APP_BASE_URL}/browser/${sessionId}/vnc.html?path=browser/${sessionId}/websockify&autoconnect=true&reconnect=true&resize=scale`;
}

export interface SessionViewInput {
  id: string;
  status: string;
  proxyMode: string;
  exitNodeId: string | null;
  exitIpSnapshot: string | null;
  exitIpError: string | null;
  exitIpCheckedAt: Date | null;
  exitIpPath: string | null;
  byoProxyHost: string | null;
  byoProxyPort: number | null;
  byoProxyScheme: string | null;
  byoProxyUsername: string | null;
  containerId: string | null;
  nekoPassword: string | null;
  startedAt: Date | null;
  endedAt: Date | null;
  createdAt: Date;
}

/** Shape every browser-session response shares (no bare credential field ever exposed). */
export function serializeSession(s: SessionViewInput) {
  return {
    id: s.id,
    status: s.status,
    proxyMode: s.proxyMode,
    exitNodeId: s.exitNodeId,
    exitIpSnapshot: s.exitIpSnapshot,
    exitIpError: s.exitIpError,
    exitIpCheckedAt: s.exitIpCheckedAt?.toISOString() ?? null,
    exitIpPath: s.exitIpPath,
    byoProxyHost: s.byoProxyHost,
    byoProxyPort: s.byoProxyPort,
    byoProxyScheme: s.byoProxyScheme,
    byoProxyUsername: s.byoProxyUsername,
    containerId: s.containerId,
    startedAt: s.startedAt?.toISOString() ?? null,
    endedAt: s.endedAt?.toISOString() ?? null,
    createdAt: s.createdAt.toISOString(),
    connectUrl: s.status === "running" ? connectUrlFor(s.id, s.nekoPassword) : null,
  };
}