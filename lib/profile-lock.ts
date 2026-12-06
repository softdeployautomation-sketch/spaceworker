import { readFile } from "fs/promises";
import { resolve } from "path";

export async function profileLockHeld(profileDir: string): Promise<boolean> {
  try {
    const raw = await readFile(resolve(profileDir, ".spaceworker-lock", "owner.json"), "utf8");
    const owner = JSON.parse(raw) as { pid?: number };
    if (!owner || typeof owner.pid !== "number" || !Number.isInteger(owner.pid) || owner.pid <= 0) {
      return false;
    }
    try {
      process.kill(owner.pid, 0);
      return true;
    } catch (err) {
      return (err as NodeJS.ErrnoException).code === "EPERM";
    }
  } catch {
    return false;
  }
}
