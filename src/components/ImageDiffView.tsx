import { useCallback, useEffect, useState } from "react";
import type { Repo } from "../store/useAppStore";
import { git } from "../lib/git";

interface Props {
  repo: Repo;
  path: string;
  commit?: { hash: string };
  isSvn: boolean;
  isStaged: boolean;
  isUntracked: boolean;
}

const EXTS = new Set([
  "png",
  "jpg",
  "jpeg",
  "gif",
  "tif",
  "tiff",
  "webp",
  "bmp",
  "ico",
]);

/** True when the path looks like an image we should preview. */
export function isImagePath(p: string): boolean {
  const ext = p.split(".").pop()?.toLowerCase() ?? "";
  return EXTS.has(ext);
}

const MIME: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  tif: "image/tiff",
  tiff: "image/tiff",
  webp: "image/webp",
  bmp: "image/bmp",
  ico: "image/x-icon",
};

function mimeOf(p: string): string {
  const ext = p.split(".").pop()?.toLowerCase() ?? "";
  return MIME[ext] ?? "image/png";
}

function fmtBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(2)} KiB`;
  return `${(n / (1024 * 1024)).toFixed(2)} MiB`;
}

function b64Size(b64: string): number {
  return Math.floor((b64.length * 3) / 4);
}

/**
 * GitHub-Desktop-style 2-up image comparison: old on the left, new on the
 * right, each with W/H/size captions and the size delta in between.
 */
export default function ImageDiffView({
  repo,
  path,
  commit,
  isSvn,
  isStaged,
  isUntracked,
}: Props) {
  const [loading, setLoading] = useState(true);
  const [oldB64, setOldB64] = useState<string | null>(null);
  const [newB64, setNewB64] = useState<string | null>(null);
  const [dims, setDims] = useState<{
    old?: [number, number];
    new?: [number, number];
  }>({});
  const [failed, setFailed] = useState<{ old?: boolean; new?: boolean }>({});

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [bNew, bOld] = await Promise.all([
        git.imageBytes(
          repo.path,
          commit
            ? isSvn
              ? `svn:rev:${commit.hash}`
              : `git:${commit.hash}`
            : "disk",
          path
        ),
        isUntracked
          ? Promise.resolve(null)
          : git.imageBytes(
              repo.path,
              commit
                ? isSvn
                  ? `svn:rev:${Number(commit.hash) - 1}`
                  : `git:${commit.hash}^`
                : isSvn
                  ? "svn:base"
                  : isStaged
                    ? "git:HEAD"
                    : "git:",
              path
            ),
      ]);
      setNewB64(bNew);
      setOldB64(bOld);
    } catch (e) {
      setNewB64(null);
      setOldB64(null);
      console.warn("image load failed", e);
    } finally {
      setLoading(false);
    }
  }, [repo.path, path, commit, isSvn, isStaged, isUntracked]);

  useEffect(() => {
    setDims({});
    setFailed({});
    load();
  }, [load]);

  if (loading) {
    return <div className="diff-placeholder">Loading image…</div>;
  }

  const oldBytes = oldB64 ? b64Size(oldB64) : 0;
  const newBytes = newB64 ? b64Size(newB64) : 0;
  const delta = newBytes - oldBytes;
  const deltaPct =
    oldBytes > 0
      ? Math.abs(Math.round((delta / oldBytes) * 100))
      : newBytes > 0
        ? 100
        : 0;

  const renderImg = (
    b64: string | null,
    side: "old" | "new",
    absentLabel: string
  ) => {
    if (!b64) {
      return <div className="imgdiff-empty">{absentLabel}</div>;
    }
    if (failed[side]) {
      return (
        <div className="imgdiff-empty">
          Preview not available — this format may not render.
        </div>
      );
    }
    return (
      <img
        className="imgdiff-img"
        src={`data:${mimeOf(path)};base64,${b64}`}
        alt={path}
        onLoad={(e) => {
          const el = e.currentTarget;
          setDims((prev) => ({
            ...prev,
            [side]: [el.naturalWidth, el.naturalHeight],
          }));
        }}
        onError={() => setFailed((prev) => ({ ...prev, [side]: true }))}
      />
    );
  };

  const caption = (b64: string | null, side: "old" | "new") => {
    if (!b64) return null;
    const d = dims[side];
    const wh = d
      ? `W: ${d[0]}px | H: ${d[1]}px | `
      : "W: … | H: … | ";
    return `${wh}Size: ${fmtBytes(b64Size(b64))}`;
  };

  return (
    <div className="imgdiff-body">
      <div className="imgdiff-row">
        <div className="imgdiff-card">
          <div className="imgdiff-tag old">
            {commit ? "Previous" : "Before"}
          </div>
          <div className="imgdiff-frame">
            {renderImg(oldB64, "old", "No earlier version")}
          </div>
          <div className="imgdiff-cap">{caption(oldB64, "old") ?? "—"}</div>
        </div>

        <div className="imgdiff-delta">
          {oldB64 && newB64 ? (
            <>
              <span className="imgdiff-delta-label">Diff:</span>{" "}
              <span
                className={
                  delta <= 0 ? "stat-del" : "stat-add"
                }
              >
                {delta <= 0 ? "" : "+"}
                {fmtBytes(delta).replace("-", "−")} ({deltaPct}%)
              </span>
            </>
          ) : (
            <span className="imgdiff-delta-label">
              {newB64 ? "New file" : "Deleted"}
            </span>
          )}
        </div>

        <div className="imgdiff-card">
          <div className="imgdiff-tag new">
            {commit ? "This commit" : "After"}
          </div>
          <div className="imgdiff-frame">
            {renderImg(newB64, "new", "File is deleted")}
          </div>
          <div className="imgdiff-cap">{caption(newB64, "new") ?? "—"}</div>
        </div>
      </div>
    </div>
  );
}
