import { useRef, type ReactNode } from "react";

interface ModalProps {
  title: string;
  onClose: () => void;
  children: ReactNode;
  /** Extra class for size variants (e.g. "modal-wide" for Settings). */
  className?: string;
}

/**
 * Standard centered modal. Closes only when a click both started and ended
 * on the backdrop — a drag-select that ends outside the dialog won't dismiss
 * it (the browser fires the click on the common ancestor in that case).
 */
export default function Modal({
  title,
  onClose,
  children,
  className,
}: ModalProps) {
  const downOnBackdrop = useRef(false);
  return (
    <div
      className="modal-backdrop"
      onMouseDown={(e) => {
        downOnBackdrop.current = e.target === e.currentTarget;
      }}
      onClick={(e) => {
        if (downOnBackdrop.current && e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className={`modal${className ? ` ${className}` : ""}`}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-title">{title}</div>
        {children}
      </div>
    </div>
  );
}
