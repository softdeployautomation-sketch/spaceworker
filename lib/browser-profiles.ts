import "server-only";
import { chmod, mkdir, rm } from "fs/promises";
import { resolve, sep } from "path";

function getBaseDir(): string {
  const dir = process.env.BROWSER_PROFILE_BASE_DIR;
  if (!dir) {
    throw new Error("BROWSER_PROFILE_BASE_DIR is not set");
  }
  return dir;
}

const BASE_DIR = getBaseDir();
const AUTOMATION_BASE_DIR =
  process.env.AUTOMATION_PROFILE_ROOT ?? "/var/spaceworker/automation-profiles";

// Guard against path traversal. Call before any fs operation.
// Automation profiles live under a sibling root because Spacebreaker's solver
// writes them; both roots are app-owned, and nothing outside them is allowed.
export function assertSafePath(dirPath: string): void {
  const normalized = resolve(dirPath);
  const roots = [resolve(BASE_DIR), resolve(AUTOMATION_BASE_DIR)];
  const allowed = roots.some((root) => normalized.startsWith(root + sep));
  if (!allowed) {
    throw new Error("Path traversal detected");
  }
}

// Returns the canonical path for a profile ID. Does NOT create the directory.
export function profileDirPath(profileId: string): string {
  return resolve(BASE_DIR, profileId);
}

// Create the profile directory on disk. Safe — validates path first.
export async function createProfileDir(profileId: string): Promise<string> {
  const dirPath = profileDirPath(profileId);
  assertSafePath(dirPath);
  await mkdir(dirPath, { recursive: true });
  // Confirmed live 2026-09-04: this directory gets bind-mounted into the Neko
  // container as the Chromium user-data-dir, and the container's browser runs
  // as an unprivileged in-container user (uid 1000) that is NOT the host user
  // this Next.js process runs as. A root/host-owned directory made Chromium
  // crash-loop immediately (crashpad database write failure) — real bug found
  // and fixed via a live spike test, not theoretical. 0777 is broad but this
  // directory only ever holds one user's own browser profile data, isolated
  // per-profileId by assertSafePath above; the alternative (matching every
  // possible Neko image flavor's exact internal UID) is far more fragile.
  await chmod(dirPath, 0o777);
  return dirPath;
}

// Delete the profile directory on disk. Safe — validates path first.
// Does not throw if directory doesn't exist.
export async function deleteProfileDir(dirPath: string): Promise<void> {
  assertSafePath(dirPath);
  await rm(dirPath, { recursive: true, force: true });
}

// ---------------------------------------------------------------------------
// TASK_135 §5 — the clone-state staging area
// ---------------------------------------------------------------------------
//
// Where a job's INBOUND state files wait between arriving from the work PC and
// being materialised into the profile at launch.
//
// A SIBLING of the profile directories (still inside BASE_DIR, so assertSafePath
// keeps applying) rather than a subdirectory OF the profile: Chromium owns the
// profile tree, and putting files it did not create inside it is a risk with no
// upside. It also means a failed transfer can be deleted without touching a
// profile that a running session may be using.

export function cloneStateDirPath(cloneJobId: string): string {
  return resolve(BASE_DIR, "clone-state", cloneJobId);
}

export async function createCloneStateDir(cloneJobId: string): Promise<string> {
  const dir = cloneStateDirPath(cloneJobId);
  assertSafePath(dir);
  await mkdir(dir, { recursive: true });
  return dir;
}

export async function deleteCloneStateDir(cloneJobId: string): Promise<void> {
  const dir = cloneStateDirPath(cloneJobId);
  assertSafePath(dir);
  await rm(dir, { recursive: true, force: true });
}