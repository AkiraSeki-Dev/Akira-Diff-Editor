import { invoke } from "@tauri-apps/api/core";

/**
 * Mirror the "hide to tray on close" setting into the backend, which makes
 * the actual CloseRequested decision (hide+prevent vs. real exit).
 */
export function setHideToTray(hide: boolean): Promise<void> {
  return invoke("set_hide_to_tray", { hide });
}
