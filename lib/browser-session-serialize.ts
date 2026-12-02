import "server-only";

const APP_BASE_URL = process.env.APP_BASE_URL ?? "http://localhost:3400";

/**
 * The public connect URL the dashboard panel iframes. Deploy-side (nginx/VPS)
 * reverse-proxies `${APP_BASE_URL}/browser/<sessionId>/` — WebSocket upgrade
 * included — to the session's noVNC container port (see browser-server/README.md).
 *
 * noVNC's HTML client is served at `vnc.html` inside the container. It connects
 * via WebSocket to the co-located websockify (same port), so no extra query
 * params are needed — the relative WebSocket URL inside `vnc.html` reaches it
 * automatically.
 */
export function connectUrlFor(sessionId: string, _nekoPassword?: string | null): string {
  return `${APP_BASE_URL}/browser/${sessionId}/vnc.html?path=/browser/${sessionId}/`;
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