// Spacebreaker login automation — the browser-act service.
//
// A long-running loopback-only HTTP process that owns the Playwright connection
// to a Chrome started by browser-server. It knows nothing about Spacebreaker's
// database, credentials, or flow state: the PHP solver worker sends one browser
// action at a time and this service performs it, returning a small state snapshot
// so the worker can decide the next step.
//
// Why a separate process: the same reason browser-server and browser-capture
// exist. A Chromium inside the Next.js systemd cgroup can get the web app killed
// by its own memory limits, and the app must keep no browser footprint.
//
// Conventions mirror browser-capture/server.ts: loopback bind, Bearer token from
// env, one-line "listening on" log, no database.

import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { mkdir } from "node:fs/promises";
import { dirname } from "node:path";

import { chromium, type Browser, type BrowserContext, type Frame, type Locator, type Page } from "playwright";

const HOST = process.env.BROWSER_ACT_HOST ?? "127.0.0.1";
const PORT = Number(process.env.BROWSER_ACT_PORT ?? 3405);
const TOKEN = process.env.BROWSER_ACT_TOKEN;
const BROWSER_SERVER_URL = process.env.BROWSER_SERVER_URL ?? "http://127.0.0.1:3401";
const BROWSER_SERVER_TOKEN = process.env.BROWSER_SERVER_TOKEN ?? "";

interface ActSession {
  sessionId: string;
  browser: Browser;
  context: BrowserContext;
  /** Slot index → Page, built from pages carrying ?sb_slot=N in their URL. */
  slots: Map<number, Page>;
  /** Target ID → slot index, from raw CDP Target.getTargets fallback. */
  targetToSlot: Map<string, number>;
  /** The leased slot this session owns (one slot = one container). */
  slotIndex: number;
  cdpPort: number;
}

const sessions = new Map<string, ActSession>();

/** Resolve the Page for a given slot index (default 0). */
function pageFor(session: ActSession, slotIndex: number): Page {
  const explicit = session.slots.get(slotIndex);
  if (explicit) return explicit;
  // Fall back to the first page if no slot map exists yet.
  const first = session.context.pages()[0];
  if (first) return first;
  throw new ActError(`no_page_for_slot_${slotIndex}`, 404);
}

class ActError extends Error {
  readonly status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "Content-Type": "application/json",
    "Content-Length": Buffer.byteLength(payload),
  });
  res.end(payload);
}

function authorized(req: IncomingMessage): boolean {
  const header = req.headers.authorization ?? "";
  return TOKEN !== undefined && TOKEN.length > 0 && header === `Bearer ${TOKEN}`;
}

async function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = chunk as Buffer;
    total += buf.length;
    if (total > 256 * 1024) throw new ActError("request_too_large", 413);
    chunks.push(buf);
  }
  if (total === 0) return {};
  return JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>;
}

function str(body: Record<string, unknown>, key: string): string {
  const value = body[key];
  if (typeof value !== "string" || value.length === 0) throw new ActError(`missing_field_${key}`);
  return value;
}

function optionalStr(body: Record<string, unknown>, key: string): string {
  const value = body[key];
  return typeof value === "string" ? value : "";
}

function num(body: Record<string, unknown>, key: string, fallback: number, min: number, max: number): number {
  const value = typeof body[key] === "number" ? (body[key] as number) : Number(body[key]);
  if (!Number.isFinite(value)) return fallback;
  return Math.max(min, Math.min(max, value));
}

/** Start a browser-server session and attach over CDP. */
async function startSession(body: Record<string, unknown>): Promise<Record<string, unknown>> {
  const sessionId = str(body, "sessionId");
  const userId = str(body, "userId");
  const profileDir = str(body, "profileDir");
  const proxyServerValue = optionalStr(body, "proxyServerValue");
  const slots = num(body, "slots", 1, 1, 8);
  const slotIndex = num(body, "slotIndex", 0, 0, 63);
  const chromeProfileNames = Array.isArray(body.chromeProfileNames)
    ? (body.chromeProfileNames as unknown[]).map(String)
    : [];
  const chromeProfileName = optionalStr(body, "chromeProfileName") || chromeProfileNames[slotIndex] || (slotIndex === 0 ? "Default" : `Profile ${slotIndex}`);

  const existing = sessions.get(sessionId);
  if (existing) {
    const firstPage = existing.slots.get(0) ?? existing.context.pages()[0];
    return { ok: true, reused: true, cdpPort: existing.cdpPort, url: firstPage?.url() ?? "" };
  }

  if (!BROWSER_SERVER_TOKEN) throw new ActError("browser_server_token_unset", 500);

  const res = await fetch(`${BROWSER_SERVER_URL}/sessions/start`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${BROWSER_SERVER_TOKEN}` },
    body: JSON.stringify({
      sessionId,
      userId,
      profileDir,
      proxyServerValue,
      cdp: true,
      slots,
      chromeProfileNames,
      slotIndex,
      chromeProfileName,
    }),
    signal: AbortSignal.timeout(120_000),
  });
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) throw new ActError(String(data.error ?? `browser_server_${res.status}`), 502);
  const cdpPort = Number(data.cdpPort);
  if (!Number.isInteger(cdpPort) || cdpPort <= 0) throw new ActError("browser_server_no_cdp_port", 502);

  // browser-server publishes CDP on host loopback. The container's own forwarder
  // may need a moment before the endpoint accepts a websocket.
  let browser: Browser | null = null;
  let lastError = "";
  for (let attempt = 0; attempt < 60 && browser === null; attempt += 1) {
    try {
      browser = await chromium.connectOverCDP(`http://127.0.0.1:${cdpPort}`, { timeout: 5_000 });
    } catch (err) {
      lastError = err instanceof Error ? err.message : String(err);
      await new Promise((r) => setTimeout(r, 1_000));
    }
  }
  if (browser === null) {
    await stopInBrowserServer(sessionId);
    throw new ActError(`cdp_connect_failed: ${lastError}`, 502);
  }

  const context = browser.contexts()[0] ?? (await browser.newContext());
  const pages = context.pages();

  // Build slot → Page map from pages whose URL carries ?sb_slot=N.
  const slotsMap = new Map<number, Page>();
  const targetToSlot = new Map<string, number>();
  for (const page of pages) {
    const m = page.url().match(/[?&]sb_slot=(\d+)/);
    if (m) {
      const si = Number(m[1]);
      if (!Number.isNaN(si)) slotsMap.set(si, page);
    }
  }

  // Fallback: raw CDP Target.getTargets would map targetId → slot index for
  // pages that haven't loaded their ?sb_slot=N query param yet. Playwright's
  // Browser API doesn't expose newCDPSession() directly, and URL-based slot
  // mapping above is the primary mechanism. This fallback is intentionally
  // omitted for now — it can be added via page.evaluate() + CDP if needed.

  // Ensure the leased slot has a page (one container = one page now).
  if (slotsMap.size === 0 && pages.length > 0) {
    slotsMap.set(slotIndex, pages[0]);
  }
  const page = slotsMap.get(slotIndex) ?? pages[0] ?? (await context.newPage());
  sessions.set(sessionId, {
    sessionId,
    browser,
    context,
    slots: slotsMap,
    targetToSlot,
    slotIndex,
    cdpPort,
  });
  return { ok: true, cdpPort, url: page.url() };
}

async function stopInBrowserServer(sessionId: string): Promise<void> {
  if (!BROWSER_SERVER_TOKEN) return;
  try {
    await fetch(`${BROWSER_SERVER_URL}/sessions/stop`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${BROWSER_SERVER_TOKEN}` },
      body: JSON.stringify({ sessionId }),
      signal: AbortSignal.timeout(15_000),
    });
  } catch {
    // Best effort. The container sweep will catch an orphan.
  }
}

function session(body: Record<string, unknown>): ActSession {
  const sessionId = str(body, "sessionId");
  const found = sessions.get(sessionId);
  if (!found) throw new ActError("session_not_started", 409);
  return found;
}

function frameOf(page: Page): Frame {
  return page.mainFrame();
}

/** Resolve one candidate to a visible Locator. */
async function resolveOne(frame: Frame, candidate: Record<string, unknown>): Promise<Locator | null> {
  const by = String(candidate.by ?? "");
  const exact = candidate.exact !== false;
  let locator: Locator;
  switch (by) {
    case "css":
      locator = frame.locator(String(candidate.selector ?? ""));
      break;
    case "role":
      locator = frame.getByRole(
        String(candidate.role ?? "button") as Parameters<Frame["getByRole"]>[0],
        candidate.name ? { name: String(candidate.name), exact } : undefined,
      );
      break;
    case "label":
      locator = frame.getByLabel(String(candidate.label ?? ""), { exact });
      break;
    case "placeholder":
      locator = frame.getByPlaceholder(String(candidate.placeholder ?? ""), { exact });
      break;
    case "text":
      locator = frame.getByText(String(candidate.text ?? ""), { exact });
      break;
    case "testid":
      locator = frame.getByTestId(String(candidate.testid ?? ""));
      break;
    default:
      return null;
  }
  const first = locator.first();
  try {
    if (await first.count() === 0) return null;
    if (!(await first.isVisible({ timeout: 1_000 }))) return null;
    return first;
  } catch {
    return null;
  }
}

/** Random integer in [min, max] inclusive. */
function randInt(min: number, max: number): number {
  return min + Math.floor(Math.random() * (max - min + 1));
}

/**
 * Move the cursor to a jittered point inside the element over several steps and
 * pause, the way a hand on a trackpad does. Playwright's own click teleports
 * the cursor in a single move event — a zero-trajectory control path that
 * behavioural layers on login endpoints score against (arXiv 2607.18659).
 * Returns the click position relative to the element, or null when the element
 * has no box (hidden / detached) so callers can fall back to a plain click.
 */
async function humanApproach(page: Page, locator: Locator): Promise<{ x: number; y: number } | null> {
  const box = await locator.boundingBox().catch(() => null);
  if (!box || box.width <= 0 || box.height <= 0) return null;
  const x = box.x + box.width * (0.35 + Math.random() * 0.3);
  const y = box.y + box.height * (0.35 + Math.random() * 0.3);
  await page.mouse.move(x, y, { steps: randInt(12, 26) });
  await page.waitForTimeout(randInt(70, 240));
  return { x: x - box.x, y: y - box.y };
}

/** Click with a human cursor approach; plain click when there is no box. */
async function humanClick(locator: Locator, timeout: number): Promise<void> {
  const page = locator.page();
  const pos = await humanApproach(page, locator);
  if (pos) await locator.click({ timeout, position: pos });
  else await locator.click({ timeout });
}

/**
 * Focus the field with a human click, then type character by character with a
 * variable cadence and occasional thinking pauses — instead of locator.fill(),
 * which writes the whole value in one shot with no keystroke events at all.
 * Falls back to locator.fill() when the element cannot take focus by click, so
 * a non-focusable field never silently loses its input.
 */
async function humanType(locator: Locator, value: string): Promise<void> {
  const page = locator.page();
  await humanClick(locator, 10_000).catch(() => undefined);
  const focused = await locator.evaluate((el) => document.activeElement === el).catch(() => false);
  if (!focused) {
    await locator.fill(value, { timeout: 15_000 });
    return;
  }
  // Select-all so a pre-filled field is replaced, not appended to.
  await page.keyboard.press("Control+A").catch(() => undefined);
  await page.waitForTimeout(randInt(60, 200));
  // Long values keep a tighter cadence so a 200-char payload cannot eat the
  // route's 120s budget; short values get the natural, variable rhythm.
  const slow = value.length <= 60;
  for (const ch of value) {
    await page.keyboard.type(ch);
    await page.waitForTimeout(slow ? randInt(45, 165) : randInt(20, 55));
    if (slow && Math.random() < 0.06) await page.waitForTimeout(randInt(250, 650));
  }
}

/** Resolve the first candidate that is visible and (where relevant) enabled. */
async function resolveLocator(page: Page, spec: Record<string, unknown>): Promise<Locator> {
  const candidates = Array.isArray(spec.candidates)
    ? (spec.candidates as Record<string, unknown>[])
    : [spec];
  for (const candidate of candidates) {
    const locator = await resolveOne(frameOf(page), candidate);
    if (locator !== null) {
      if (await locator.isEnabled().catch(() => true)) return locator;
    }
  }
  throw new ActError("locator_not_found", 404);
}

async function textSnapshot(page: Page): Promise<string> {
  try {
    return (await page.locator("body").innerText({ timeout: 3_000 })).slice(0, 20_000);
  } catch {
    return "";
  }
}

async function countVisible(page: Page, selector: string): Promise<number> {
  try {
    const locator = page.locator(selector);
    const count = await locator.count();
    let visible = 0;
    for (let i = 0; i < Math.min(count, 10); i += 1) {
      if (await locator.nth(i).isVisible().catch(() => false)) visible += 1;
    }
    return visible;
  } catch {
    return 0;
  }
}

interface Snapshot {
  url: string;
  title: string;
  text: string;
  signals: Record<string, boolean | string>;
  blocker: { type: string; detail?: string; number?: string; method?: string } | null;
  success: boolean;
}

async function snapshot(page: Page, cfg: { successUrl?: string; successText?: string; successSelector?: string }): Promise<Snapshot> {
  const url = page.url();
  const title = await page.title().catch(() => "");
  const text = await textSnapshot(page);
  const lower = text.toLowerCase();

  const passwordVisible = (await countVisible(page, "input[type=password]")) > 0;
  const emailVisible = (await countVisible(page, 'input[type=email], input[name="identifier"]')) > 0;
  const codeVisible = (await countVisible(
    page,
    'input[autocomplete="one-time-code"], input[type=tel], input[name="code"], input#idvPreregisteredPhonePin, input[aria-label*="code" i], input[aria-label*="verification" i]',
  )) > 0;
  const captchaVisible = (await countVisible(
    page,
    'iframe[src*="recaptcha"], iframe[title*="reCAPTCHA" i], iframe[src*="hcaptcha"], .g-recaptcha, [data-sitekey], #captcha',
  )) > 0;
  const passkeyText = /passkey|use your fingerprint|face unlock|use your device/i.test(lower);
  const wrongPassword = /wrong password|couldn.t find your google account|incorrect password|password was changed/i.test(lower);
  const clickYes = /tap yes|check your phone|did you just try to sign in|yes, it.s me|open the gmail app/i.test(lower);
  const tapNumber = /tap the number|tap the matching number|enter the number shown|match the number|tap a number/i.test(lower);
  // The "Verify it's you" page shows the number to tap on the phone as a
  // heading and repeats it in the sentence. Prefer the sentence because a bare
  // two-digit heading can be confused with other page furniture.
  const numberMatch =
    text.match(/then tap\s+(\d{1,3})\s+on your phone/i) ??
    text.match(/tap\s+(\d{1,3})\s+on your phone/i) ??
    text.match(/tap the number\s+(\d{1,3})/i) ??
    text.match(/tap\s+(\d{1,3})\s+to verify/i);
  const verificationNumber = numberMatch ? numberMatch[1] : "";
  const codeDisplay = /enter this code|verification code|this code will expire|g-\d{6}/i.test(lower);
  const mfaText = /2-step verification|verify it.s you|enter the code|security code/i.test(lower);
  // Google's "Choose how you want to sign in" sheet lists the available 2FA
  // methods. The visitor's order is: tap yes on the phone, then an SMS code to
  // the phone number, then tap the number shown on screen.
  const tapYesOption = /tap yes on your phone or tablet|tap yes on the device your recovery email is signed into/i.test(lower);
  const smsOption = /get a verification code at/i.test(lower);
  const authChooser = /choose how you want to sign in|choose how to sign in|select how you want to sign in/i.test(lower) || smsOption;

  const successUrl = cfg.successUrl?.trim() ?? "";
  const successText = cfg.successText?.trim() ?? "";
  const successSelector = cfg.successSelector?.trim() ?? "";
  const urlHit = successUrl !== "" && url.startsWith(successUrl);
  const textHit = successText !== "" && lower.includes(successText.toLowerCase());
  const selectorHit = successSelector !== "" && (await countVisible(page, successSelector)) > 0;
  // B6 — strict Gmail success: the inbox (mail.google.com) only, never the
  // account page (myaccount.google.com) which can appear mid-flow.
  const googleSuccess = /^https:\/\/mail\.google\.com\//.test(url);
  const success = urlHit || textHit || selectorHit || googleSuccess;

  const signals = {
    passwordVisible,
    emailVisible,
    codeVisible,
    captchaVisible,
    passkeyText,
    wrongPassword,
    clickYes,
    tapNumber,
    codeDisplay,
    mfaText,
    verificationNumber,
    authChooser,
    tapYesOption,
    smsOption,
  };

  let blocker: Snapshot["blocker"] = null;
  if (wrongPassword) blocker = { type: "wrong_password" };
  else if (codeVisible) blocker = { type: "mfa_code" };
  // On the method chooser, prefer the phone tap, then the SMS code, before any
  // number the page may also mention. Do this before clickYes/tapNumber so the
  // chooser is not mistaken for the number page.
  else if (authChooser && tapYesOption) blocker = { type: "auth_method", method: "tap_yes" };
  else if (authChooser && smsOption) blocker = { type: "auth_method", method: "sms" };
  else if (tapNumber) blocker = { type: "device_approval", detail: "tap_number", number: verificationNumber || undefined };
  else if (verificationNumber) blocker = { type: "device_approval", detail: "tap_number", number: verificationNumber };
  else if (clickYes) blocker = { type: "device_approval", detail: "click_yes" };
  else if (codeDisplay) blocker = { type: "code_display" };
  else if (captchaVisible) blocker = { type: "captcha" };
  else if (passkeyText && !passwordVisible) blocker = { type: "passkey_only" };
  // "Verify it's you" is a device-approval page even before the mfa text is
  // visible, as long as a number is shown. Keep it after the number branch so
  // the visitor gets the number, not a generic code prompt.
  else if (mfaText) blocker = { type: "mfa_code" };

  return { url, title, text, signals, blocker, success };
}

async function choosePasswordLogin(page: Page, labels: string[]): Promise<Record<string, unknown>> {
  // The email step's click already settled, but a slow SPA render can still be
  // a few hundred ms behind. Give the password field a short chance to appear.
  await page.waitForSelector("input[type=password]", { timeout: 3_000 }).catch(() => undefined);
  if ((await countVisible(page, "input[type=password]")) > 0) {
    return { ok: true, already: true };
  }
  const clicked: string[] = [];
  const seen = new Set<string>();
  // Two passes: "Try another way" opens a menu whose "Enter your password"
  // entry is not on the page until after the first click.
  for (let pass = 0; pass < 2; pass += 1) {
    for (const label of labels) {
      if (seen.has(label)) continue;
      seen.add(label);
      let locator = await resolveOne(frameOf(page), { by: "role", role: "button", name: label, exact: false });
      if (locator === null) locator = await resolveOne(frameOf(page), { by: "role", role: "link", name: label, exact: false });
      if (locator === null) locator = await resolveOne(frameOf(page), { by: "text", text: label, exact: false });
      if (locator === null) continue;
      try {
        await humanClick(locator, 5_000);
        clicked.push(label);
        await page.waitForTimeout(1_200);
      } catch {
        continue;
      }
      await page.waitForSelector("input[type=password]", { timeout: 2_000 }).catch(() => undefined);
      if ((await countVisible(page, "input[type=password], input[name=password]")) > 0) {
        return { ok: true, already: false, clicked: clicked.join(" > ") };
      }
    }
  }
  // If Google rejected the email itself there is no password step to find.
  // Distinguish that from a genuine "no password option" layout change so the
  // operator sees "account not found" instead of a misleading solver error.
  // Google serves typographic apostrophes (U+2019) and variable spacing, so
  // compare a lowercase alphanumerics-only digest of the page text.
  const pageText = (await page.textContent("body").catch(() => "")) ?? "";
  const compact = pageText.toLowerCase().replace(/[^a-z0-9]+/g, "");
  if (/couldntfind(this|your)(google)?account/.test(compact) || /enteravalidemail/.test(compact)) {
    return { ok: false, error: "account_not_found" };
  }
  return { ok: false, error: clicked.length > 0 ? "password_option_not_found" : "password_option_missing", clicked };
}

async function chooseAuthMethod(page: Page, prefer: string[]): Promise<Record<string, unknown>> {
  const methods: Record<string, string[]> = {
    tap_yes: [
      "Tap Yes on your phone or tablet",
      "Tap Yes on the device your recovery email is signed into",
    ],
    sms: ["Get a verification code at"],
  };
  const order = prefer.length > 0 ? prefer : ["tap_yes", "sms"];
  const tried: string[] = [];

  for (const method of order) {
    for (const label of methods[method] ?? []) {
      let locator = await resolveOne(frameOf(page), { by: "role", role: "button", name: label, exact: false });
      if (locator === null) locator = await resolveOne(frameOf(page), { by: "role", role: "link", name: label, exact: false });
      if (locator === null) locator = await resolveOne(frameOf(page), { by: "text", text: label, exact: false });
      if (locator === null) {
        tried.push(label);
        continue;
      }
      try {
        const before = page.url();
        const navigated = page
          .waitForURL((u) => u.toString() !== before, { timeout: 5_000 })
          .catch(() => undefined);
        await humanClick(locator, 5_000);
        await Promise.race([navigated, page.waitForTimeout(2_000)]);
        await page.waitForLoadState("domcontentloaded", { timeout: 5_000 }).catch(() => undefined);
        await page.waitForTimeout(500);
        return { ok: true, method, label, url: page.url(), snapshot: await snapshot(page, {}) };
      } catch {
        tried.push(label);
        continue;
      }
    }
  }

  return { ok: false, error: "auth_method_missing", tried };
}

async function perform(body: Record<string, unknown>): Promise<Record<string, unknown>> {
  const action = str(body, "action");

  if (action === "stop") {
    const sessionId = str(body, "sessionId");
    const found = sessions.get(sessionId);
    if (found) {
      sessions.delete(sessionId);
      await found.browser.close().catch(() => undefined);
    }
    await stopInBrowserServer(sessionId);
    return { ok: true };
  }

  const current = session(body);
  const slotIndex = num(body, "slotIndex", current.slotIndex, 0, 63);
  const page = pageFor(current, slotIndex);

  switch (action) {
    case "goto": {
      const url = str(body, "url");
      const waitUntil = optionalStr(body, "waitUntil") || "domcontentloaded";
      const timeout = num(body, "timeoutMs", 45_000, 1_000, 120_000);
      const res = await page.goto(url, { waitUntil: waitUntil as "load" | "domcontentloaded" | "networkidle", timeout });
      return { ok: true, status: res?.status() ?? null, url: page.url(), snapshot: await snapshot(page, {}) };
    }
    case "fill": {
      const locator = await resolveLocator(page, (body.locator as Record<string, unknown>) ?? {});
      const value = str(body, "value");
      await humanType(locator, value);
      return { ok: true, filled: true };
    }
    case "click": {
      const locator = await resolveLocator(page, (body.locator as Record<string, unknown>) ?? {});
      const waitFor = optionalStr(body, "waitFor");
      const timeout = num(body, "timeoutMs", 30_000, 1_000, 120_000);
      if (waitFor === "navigation") {
        // Google's sign-in is a SPA: the URL can change without a fresh
        // domcontentloaded, and waiting on the already-loaded document returns
        // before the next step renders. Wait for a URL change, then settle.
        const before = page.url();
        const navigated = page
          .waitForURL((u) => u.toString() !== before, { timeout })
          .catch(() => undefined);
        await humanClick(locator, timeout);
        await Promise.race([navigated, page.waitForTimeout(2_000)]);
        await page.waitForLoadState("domcontentloaded", { timeout: 5_000 }).catch(() => undefined);
        await page.waitForTimeout(500);
      } else {
        await humanClick(locator, timeout);
        await page.waitForTimeout(num(body, "settleMs", 750, 0, 10_000));
      }
      return { ok: true, url: page.url(), snapshot: await snapshot(page, {}) };
    }
    case "press": {
      const key = str(body, "key");
      // Enter/Return is almost always the submit keystroke; a human pauses
      // 400–1500 ms between finishing a field and pressing it, and Akamai
      // scores keydown latency on the login form.
      if (/^(enter|return)$/i.test(key)) await page.waitForTimeout(randInt(400, 1_500));
      await page.keyboard.press(key);
      await page.waitForTimeout(num(body, "settleMs", 500, 0, 10_000));
      return { ok: true, url: page.url() };
    }
    case "wait": {
      const timeout = num(body, "timeoutMs", 30_000, 1_000, 300_000);
      if (typeof body.urlIncludes === "string" && body.urlIncludes) {
        await page.waitForURL((u) => u.toString().includes(String(body.urlIncludes)), { timeout });
      } else if (typeof body.selector === "string" && body.selector) {
        await page.waitForSelector(body.selector, { timeout });
      } else {
        await page.waitForTimeout(timeout);
      }
      return { ok: true, url: page.url() };
    }
    case "choose_password_login": {
      const labels = Array.isArray(body.labels) ? body.labels.map(String) : [];
      return choosePasswordLogin(page, labels);
    }
    case "choose_auth_method": {
      const prefer = Array.isArray(body.prefer) ? body.prefer.map(String) : [];
      return chooseAuthMethod(page, prefer);
    }
    case "detect": {
      return {
        ok: true,
        snapshot: await snapshot(page, {
          successUrl: optionalStr(body, "successUrl"),
          successText: optionalStr(body, "successText"),
          successSelector: optionalStr(body, "successSelector"),
        }),
      };
    }
    case "state": {
      const snap = await snapshot(page, {
        successUrl: optionalStr(body, "successUrl"),
        successText: optionalStr(body, "successText"),
        successSelector: optionalStr(body, "successSelector"),
      });
      return { ok: true, ...snap };
    }
    case "screenshot": {
      const outputPath = str(body, "outputPath");
      await mkdir(dirname(outputPath), { recursive: true });
      await page.screenshot({ path: outputPath, fullPage: !!body.fullPage });
      return { ok: true, outputPath };
    }
    default:
      throw new ActError(`unknown_action_${action}`);
  }
}

const server = createServer(async (req, res) => {
  if (!authorized(req)) {
    sendJson(res, 401, { error: "unauthorized" });
    return;
  }
  if (req.method !== "POST" || !req.url?.startsWith("/act")) {
    sendJson(res, 404, { error: "not_found" });
    return;
  }

  try {
    const body = await readJson(req);
    const action = optionalStr(body, "action");
    const result = action === "start" ? await startSession(body) : await perform(body);
    sendJson(res, 200, result);
  } catch (err) {
    const status = err instanceof ActError ? err.status : 500;
    const message = err instanceof Error ? err.message : "browser_act_error";
    sendJson(res, status, { ok: false, error: message });
  }
});

server.listen(PORT, HOST, () => {
  console.log(`browser act service listening on ${HOST}:${PORT}`);
});
