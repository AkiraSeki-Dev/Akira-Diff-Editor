import { check, type Update } from "@tauri-apps/plugin-updater";

/** Minimal, serialisable description of an available app update. */
export interface UpdateInfo {
  version: string;
  /** Release notes, when the publisher provided them. */
  body?: string;
}

/**
 * The live `Update` resource for the most recent check. Held in module scope
 * (not the store) because it wraps a backend resource id that `install()`
 * needs — only the serialisable `UpdateInfo` goes into the store.
 */
let pending: Update | null = null;

/** Release the held update resource without installing (user dismissed). */
function releasePending(): void {
  const p = pending;
  pending = null;
  if (p) void p.close().catch(() => {});
}

/**
 * Check the configured endpoint for an available update.
 *
 * Resolves to an {@link UpdateInfo} when an update is available, else `null`.
 * Endpoint/network errors — including "no release published yet" (a 404 on
 * `latest.json`) — resolve to `null` rather than throwing, so the UI stays
 * quiet until there is genuinely something to install.
 */
export async function checkForUpdate(): Promise<UpdateInfo | null> {
  releasePending();
  try {
    const update = await check();
    if (!update) return null;
    pending = update;
    return { version: update.version, body: update.body };
  } catch (e) {
    console.warn("update check failed", e);
    return null;
  }
}

/**
 * Download and install the update found by the last {@link checkForUpdate}.
 * On Windows this launches the installer and restarts the app; on other
 * platforms the app must be relaunched to pick up the new version.
 */
export async function installPending(): Promise<void> {
  const p = pending;
  pending = null;
  if (!p) throw new Error("No pending update to install");
  await p.downloadAndInstall();
}
