import { useEffect, useState } from "react";

interface Props {
  title: string;
  message?: string;
  /** Text-input mode: resolves with the entered value. */
  input?: {
    placeholder?: string;
    initial?: string;
    submitLabel?: string;
    /** Return an error string to block submit. */
    validate?: (v: string) => string | null;
  };
  /** Choice mode: resolves with the clicked option's value. */
  choices?: { label: string; value: string; hint?: string; danger?: boolean }[];
  /** Optional checkbox; its state is passed to onResolve as the 2nd arg. */
  checkbox?: { label: string };
  onResolve: (value: string, checked?: boolean) => void;
  onClose: () => void;
}

/**
 * Small modal for one question at a time: either a text input
 * (branch name, tag name, amend message) or a list of choices
 * (reset mode, reorder direction).
 */
export default function PromptDialog({
  title,
  message,
  input,
  choices,
  checkbox,
  onResolve,
  onClose,
}: Props) {
  const [value, setValue] = useState(input?.initial ?? "");
  const [checked, setChecked] = useState(false);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const submit = () => {
    if (input?.validate) {
      const err = input.validate(value);
      if (err) {
        alert(err);
        return;
      }
    }
    onResolve(value, checkbox ? checked : undefined);
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal prompt-modal" onClick={(e) => e.stopPropagation()}>
        <div className="modal-title">{title}</div>
        {message && <div className="prompt-message">{message}</div>}
        {input && (
          <input
            className="text-input prompt-input"
            autoFocus
            placeholder={input.placeholder}
            value={value}
            onChange={(e) => setValue(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && submit()}
          />
        )}
        {checkbox && (
          <label className="prompt-checkbox">
            <input
              type="checkbox"
              checked={checked}
              onChange={(e) => setChecked(e.target.checked)}
            />
            {checkbox.label}
          </label>
        )}
        {choices && (
          <div className="prompt-choices">
            {choices.map((c) => (
              <button
                key={c.value}
                className={`prompt-choice${c.danger ? " danger" : ""}`}
                onClick={() => onResolve(c.value)}
              >
                <span className="prompt-choice-label">{c.label}</span>
                {c.hint && <span className="prompt-choice-hint">{c.hint}</span>}
              </button>
            ))}
          </div>
        )}
        <div className="modal-actions">
          <button className="btn btn-ghost" onClick={onClose}>
            Cancel
          </button>
          {input && (
            <button
              className="btn btn-primary"
              onClick={submit}
              disabled={value.trim().length === 0}
            >
              {input.submitLabel ?? "OK"}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
