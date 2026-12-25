import { useEffect, useRef, useState } from "react";
import { hexToHsl, hslToHex, hslToRgb, isValidHex } from "../lib/color";

/** Internal resolution of the saturation/lightness field. */
const AREA_W = 216;
const AREA_H = 150;

/**
 * In-app color picker: saturation/lightness field + hue slider + hex.
 * Anchored just below the clicked swatch; Apply commits the hex.
 */
export default function ColorPicker({
  x,
  y,
  initial,
  onPick,
  onClose,
}: {
  x: number;
  y: number;
  initial: string;
  onPick: (hex: string) => void;
  onClose: () => void;
}) {
  const [init] = useState(() => hexToHsl(initial));
  const [h, setH] = useState(init[0]);
  const [s, setS] = useState(init[1]);
  const [l, setL] = useState(init[2]);
  const [hexText, setHexText] = useState(initial);
  const hex = hslToHex(h, s, l);
  const areaRef = useRef<HTMLCanvasElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const dragging = useRef(false);
  const hexTyping = useRef(false);

  // Keep the hex text in lockstep with field/slider drags, unless the
  // user is actively typing (then their text wins until blur).
  useEffect(() => {
    if (!hexTyping.current) setHexText(hex);
  }, [hex]);

  // Clamp into the viewport (panel ≈ 300px tall).
  const [pos] = useState(() => ({
    left: Math.max(8, Math.min(x, window.innerWidth - 248)),
    top:
      y + 308 > window.innerHeight ? Math.max(8, y - 308) : y,
  }));

  // Paint the field with the TRUE hsl(h,s,l) per pixel — CSS gradient
  // blending in sRGB would make the pixel under the thumb differ from
  // the shown hex. Repainted only when the hue changes.
  useEffect(() => {
    const cv = areaRef.current;
    const ctx = cv?.getContext("2d");
    if (!cv || !ctx) return;
    const img = ctx.createImageData(AREA_W, AREA_H);
    const d = img.data;
    for (let y = 0; y < AREA_H; y++) {
      const l = (1 - y / (AREA_H - 1)) * 100;
      for (let x = 0; x < AREA_W; x++) {
        const s = (x / (AREA_W - 1)) * 100;
        const [r, g, b] = hslToRgb(h, s, l);
        const i = (y * AREA_W + x) * 4;
        d[i] = r;
        d[i + 1] = g;
        d[i + 2] = b;
        d[i + 3] = 255;
      }
    }
    ctx.putImageData(img, 0, 0);
  }, [h]);

  // Close on Escape or an outside click.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    const onDown = (e: PointerEvent) => {
      if (panelRef.current && !panelRef.current.contains(e.target as Node))
        onClose();
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("pointerdown", onDown);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("pointerdown", onDown);
    };
  }, [onClose]);

  const updateFromPointer = (e: React.PointerEvent) => {
    const rect = areaRef.current?.getBoundingClientRect();
    if (!rect) return;
    const cs = Math.min(100, Math.max(0, ((e.clientX - rect.left) / rect.width) * 100));
    const cl = Math.min(100, Math.max(0, (1 - (e.clientY - rect.top) / rect.height) * 100));
    setS(cs);
    setL(cl);
  };

  const onHexChange = (v: string) => {
    setHexText(v);
    if (isValidHex(v)) {
      const [nh, ns, nl] = hexToHsl(v);
      setH(nh);
      setS(ns);
      setL(nl);
    }
  };

  return (
    <div
      ref={panelRef}
      className="color-picker"
      style={{ left: pos.left, top: pos.top }}
      onPointerDown={(e) => e.stopPropagation()}
    >
      <div
        className="cp-area"
        onPointerDown={(e) => {
          e.preventDefault();
          dragging.current = true;
          (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
          updateFromPointer(e);
        }}
        onPointerMove={(e) => dragging.current && updateFromPointer(e)}
        onPointerUp={() => (dragging.current = false)}
      >
        <canvas ref={areaRef} className="cp-canvas" width={AREA_W} height={AREA_H} />
        <div
          className="cp-thumb"
          style={{ left: `${s}%`, top: `${100 - l}%`, borderColor: l > 55 ? "#111" : "#fff" }}
        />
      </div>
      <input
        className="hue-range"
        type="range"
        min={0}
        max={359}
        step={1}
        value={Math.round(h)}
        onChange={(e) => setH(Number(e.target.value))}
        aria-label="Hue"
      />
      <div className="cp-row">
        <span className="cp-swatch" title="Current" style={{ background: initial }} />
        <span className="cp-swatch" style={{ background: hex }} />
        <input
          className="text-input cp-hex"
          value={hexText}
          spellCheck={false}
          onFocus={() => (hexTyping.current = true)}
          onChange={(e) => onHexChange(e.target.value)}
          onBlur={() => {
            hexTyping.current = false;
            setHexText(hex);
          }}
        />
      </div>
      <div className="cp-actions">
        <button className="btn btn-ghost btn-sm" onClick={onClose}>
          Cancel
        </button>
        <button className="btn btn-sm" onClick={() => onPick(hex)}>
          Apply
        </button>
      </div>
    </div>
  );
}
