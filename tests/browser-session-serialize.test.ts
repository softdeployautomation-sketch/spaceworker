import { test } from "node:test";
import assert from "node:assert/strict";
import Module from "node:module";

// ---------------------------------------------------------------------------
// Browser "Failed to connect" guard (2026-12-03).
//
// The deployed noVNC client is 1.0.0 (Ubuntu Jammy apt), whose app/ui.js builds
// the WebSocket URL as `ws(s)://host:port/` + `path`. A `path` beginning with a
// slash therefore becomes `//browser/<id>/`, nginx forwards the double slash
// unchanged, and browser-server's `/browser/` matcher 404s → the UI shows
// "Failed to connect". This suite fails if the leading slash comes back, the
// websockify endpoint is dropped, or autoconnect is lost.
// ---------------------------------------------------------------------------

process.env.APP_BASE_URL = "https://spaceworker.top";

const loader = Module as unknown as {
  _load: (r: string, p: NodeModule | undefined, m: boolean) => unknown;
};
const originalLoad = loader._load;
loader._load = function patched(request, parent, isMain) {
  if (request === "server-only") return {};
  return originalLoad.call(this, request, parent, isMain);
};

/* eslint-disable @typescript-eslint/no-require-imports */
const { connectUrlFor } = require("../lib/browser-session-serialize") as {
  connectUrlFor: (sessionId: string, nekoPassword?: string | null) => string;
};
/* eslint-enable @typescript-eslint/no-require-imports */

test("connectUrlFor targets websockify under the single-slash browser prefix", () => {
  const id = "cmx77qzk406igki36v308ntij";
  const url = new URL(connectUrlFor(id));

  assert.equal(url.origin, "https://spaceworker.top");
  assert.equal(url.pathname, `/browser/${id}/vnc.html`);
  // noVNC 1.0.0 does `url += '/' + path`; a leading slash here yields '//'.
  assert.equal(url.searchParams.get("path"), `browser/${id}/websockify`);
  assert.equal(url.searchParams.get("autoconnect"), "true");
  assert.equal(url.searchParams.get("reconnect"), "true");
  // noVNC 1.0.0 defaults resize=off, which crops the 1280x720 desktop in the
  // panel/pop-out iframe ("too zoomed", 2026-12-03). scale fits it client-side.
  assert.equal(url.searchParams.get("resize"), "scale");
  assert.ok(!url.href.includes("//browser/"), "connect URL must never contain //browser/");
});
