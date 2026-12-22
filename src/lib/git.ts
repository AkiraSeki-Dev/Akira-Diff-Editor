import { invoke } from "@tauri-apps/api/core";

/**
 * Typed wrappers around Tauri commands.
 * The git commands are added in Phase 2 as the Rust backend lands.
 */

export interface AppInfo {
  name: string;
  version: string;
}

export function appInfo(): Promise<AppInfo> {
  return invoke<AppInfo>("app_info");
}
