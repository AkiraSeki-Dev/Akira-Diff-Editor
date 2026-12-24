import { useEffect, useState } from "react";
import type { Repo } from "../store/useAppStore";
import { useAppStore } from "../store/useAppStore";
import { git, type Commit } from "../lib/git";
import Modal from "./Modal";

interface Props {
  repo: Repo;
  commit: Commit;
  onClose: () => void;
  /** Re-run after a successful publish (refresh history/tags). */
  onDone: () => void;
}

/**
 * Publish a GitHub release for a commit: creates the local tag (if
 * needed), pushes it, then POSTs a release to the GitHub API.
 */
export default function ReleaseDialog({ repo, commit, onClose, onDone }: Props) {
  const showToast = useAppStore((s) => s.showToast);
  const accounts = useAppStore((s) => s.accounts);
  const activeAccountId = useAppStore((s) => s.activeAccountId);
  const account = accounts.find((a) => a.id === activeAccountId) ?? null;

  const [tagName, setTagName] = useState("");
  const [title, setTitle] = useState("");
  const [notes, setNotes] = useState("");
  const [prerelease, setPrerelease] = useState(false);
  const [publishing, setPublishing] = useState(false);
  const [tagBusy, setTagBusy] = useState(false);
  const [tagElsewhere, setTagElsewhere] = useState(false);

  // Prefill from a tag already on this commit, else suggest v1.0.0.
  useEffect(() => {
    let cancelled = false;
    git.commitTags(repo.path, commit.hash)
      .then((tags) => {
        if (!cancelled) setTagName(tags[0] ?? "v1.0.0");
      })
      .catch(() => {
        if (!cancelled) setTagName("v1.0.0");
      });
    return () => {
      cancelled = true;
    };
  }, [repo.path, commit.hash]);

  // Live check: does this tag already point at a different commit?
  useEffect(() => {
    const t = tagName.trim();
    setTagBusy(false);
    if (!t) {
      setTagElsewhere(false);
      return;
    }
    setTagBusy(true);
    let cancelled = false;
    git.tagTarget(repo.path, t)
      .then((target) => {
        if (!cancelled) setTagElsewhere(target !== "" && target !== commit.hash);
      })
      .catch(() => {
        if (!cancelled) setTagElsewhere(false);
      })
      .finally(() => {
        if (!cancelled) setTagBusy(false);
      });
    return () => {
      cancelled = true;
    };
  }, [tagName, repo.path, commit.hash]);

  const canPublish =
    tagName.trim() !== "" && !tagElsewhere && !publishing && !tagBusy;

  const publish = async () => {
    if (!canPublish) return;
    const t = tagName.trim();
    if (!account?.token)
      return showToast("Sign in to GitHub first (Settings)");

    // GitHub owner/repo from the origin remote.
    let ownerRepo: string | null = null;
    try {
      const url = await git.remoteUrl(repo.path);
      const m =
        url.match(/^https?:\/\/github\.com\/([^/]+)\/([^/.]+)(?:\.git)?$/) ||
        url.match(/^git@github\.com:([^/]+)\/([^/.]+)(?:\.git)?$/);
      if (m) ownerRepo = `${m[1]}/${m[2]}`;
    } catch {
      // fall through
    }
    if (!ownerRepo) return showToast("No GitHub origin remote on this repo");

    setPublishing(true);
    try {
      // 1) Make sure the tag exists locally at this commit.
      const target = await git.tagTarget(repo.path, t);
      if (target === "") await git.tagCommit(repo.path, t, commit.hash);
      // 2) Push the tag.
      await git.pushTag(repo.path, t);
      // 3) Create the release.
      const res = await fetch(
        `https://api.github.com/repos/${ownerRepo}/releases`,
        {
          method: "POST",
          headers: {
            Authorization: `token ${account.token}`,
            Accept: "application/vnd.github+json",
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            tag_name: t,
            name: title.trim() || t,
            body: notes,
            draft: false,
            prerelease,
          }),
        }
      );
      if (!res.ok) {
        const err = (await res.json().catch(() => null)) as
          | { message?: string }
          | null;
        if (res.status === 422) {
          showToast(`Tag ${t} already has a release`);
        } else {
          throw new Error(err?.message ?? `GitHub API ${res.status}`);
        }
      } else {
        const rel = (await res.json()) as { html_url?: string };
        showToast(
          `${prerelease ? "Pre-release" : "Release"} ${t} published`
        );
        onClose();
        onDone();
        if (rel.html_url) git.openUrl(rel.html_url).catch(() => {});
      }
    } catch (e) {
      showToast(`Publishing release failed: ${String(e)}`);
    } finally {
      setPublishing(false);
    }
  };

  return (
    <Modal title="Publish GitHub release" onClose={onClose}>
      <div className="release-commit">
        {commit.shortHash} · {commit.message}
      </div>
      <div className="release-fields">
        <div>
          <label className="field-label">Tag name</label>
          <input
            className="text-input"
            value={tagName}
            onChange={(e) => setTagName(e.target.value)}
            placeholder="v1.0.0"
            spellCheck={false}
            autoFocus
          />
          {tagElsewhere && (
            <div className="release-warn">
              {tagName.trim()} already points at a different commit
            </div>
          )}
        </div>
        <div>
          <label className="field-label">
            Release title <span className="field-opt">optional</span>
          </label>
          <input
            className="text-input"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder={tagName.trim() || "v1.0.0"}
            spellCheck={false}
          />
        </div>
        <div>
          <label className="field-label">
            What&rsquo;s changed <span className="field-opt">optional</span>
          </label>
          <textarea
            className="text-input release-notes"
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            placeholder="Release notes (markdown)"
            rows={4}
          />
        </div>
        <label className="prompt-checkbox">
          <input
            type="checkbox"
            checked={prerelease}
            onChange={(e) => setPrerelease(e.target.checked)}
          />
          This is a pre-release
        </label>
      </div>
      <div className="settings-hint">
        Creates the tag, pushes it to origin, and publishes the release to
        GitHub.
      </div>
      <div className="modal-actions">
        <button className="btn btn-ghost" onClick={onClose}>
          Cancel
        </button>
        <button
          className="btn btn-primary"
          onClick={publish}
          disabled={!canPublish}
        >
          {publishing ? "Publishing…" : "Publish release"}
        </button>
      </div>
    </Modal>
  );
}
