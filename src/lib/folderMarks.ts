/**
 * Sidebar folder marks. "bohemia" = Bohemia Interactive content (Jira
 * Cloud applies to commits from its repos); "rhs" = RHS content.
 * Keyed by folder path, in localStorage so it survives restarts.
 */
export type FolderMark = "bohemia" | "rhs";

export type FolderMarkMap = Record<string, FolderMark>;

const LS_FOLDER_MARKS = "akira:sbFolderMarks";

function loadAll(): FolderMarkMap {
  try {
    const raw = localStorage.getItem(LS_FOLDER_MARKS);
    const v = raw ? JSON.parse(raw) : {};
    return v && typeof v === "object" ? v : {};
  } catch {
    return {};
  }
}

export function loadFolderMarks(): FolderMarkMap {
  return loadAll();
}

/**
 * The mark on `path` or its nearest marked ancestor (a repo filed under
 * "Bohemia Interactive/Assets" inherits a mark on "Bohemia Interactive").
 */
export function markForFolder(path: string | undefined): FolderMark | undefined {
  if (!path) return undefined;
  const all = loadAll();
  let p = path;
  while (p) {
    const m = all[p];
    if (m) return m;
    const idx = p.lastIndexOf("/");
    p = idx > 0 ? p.slice(0, idx) : "";
  }
  return undefined;
}

/** True when the folder (or an ancestor) is marked Bohemia. */
export function isBohemiaFolder(path: string | undefined): boolean {
  return markForFolder(path) === "bohemia";
}

/** True when the folder (or an ancestor) is marked RHS. */
export function isRhsFolder(path: string | undefined): boolean {
  return markForFolder(path) === "rhs";
}

/** Set (or clear, with null) a folder's mark; returns the new map. */
export function setFolderMark(
  folder: string,
  mark: FolderMark | null
): FolderMarkMap {
  const all = loadAll();
  if (mark === null) delete all[folder];
  else all[folder] = mark;
  try {
    localStorage.setItem(LS_FOLDER_MARKS, JSON.stringify(all));
  } catch {
    // storage full/blocked — marks stay in memory for this session
  }
  return all;
}
