/** Small color math for the theme settings (hex <-> HSL). */

export function isValidHex(c: string): boolean {
  return /^#[0-9a-fA-F]{6}$/.test(c);
}

export function hexToHsl(hex: string): [number, number, number] {
  const r = parseInt(hex.slice(1, 3), 16) / 255;
  const g = parseInt(hex.slice(3, 5), 16) / 255;
  const b = parseInt(hex.slice(5, 7), 16) / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  let h = 0;
  let s = 0;
  const l = (max + min) / 2;
  if (max !== min) {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    switch (max) {
      case r:
        h = (g - b) / d + (g < b ? 6 : 0);
        break;
      case g:
        h = (b - r) / d + 2;
        break;
      default:
        h = (r - g) / d + 4;
    }
    h /= 6;
  }
  return [h * 360, s * 100, l * 100];
}

/** HSL (h 0-360, s/l 0-100) → 0-255 RGB channels. */
export function hslToRgb(h: number, s: number, l: number): [number, number, number] {
  h = ((h % 360) + 360) % 360;
  s = Math.min(100, Math.max(0, s)) / 100;
  l = Math.min(100, Math.max(0, l)) / 100;
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = l - c / 2;
  let r = 0;
  let g = 0;
  let b = 0;
  if (h < 60) [r, g, b] = [c, x, 0];
  else if (h < 120) [r, g, b] = [x, c, 0];
  else if (h < 180) [r, g, b] = [0, c, x];
  else if (h < 240) [r, g, b] = [0, x, c];
  else if (h < 300) [r, g, b] = [x, 0, c];
  else [r, g, b] = [c, 0, x];
  return [
    Math.round((r + m) * 255),
    Math.round((g + m) * 255),
    Math.round((b + m) * 255),
  ];
}

export function hslToHex(h: number, s: number, l: number): string {
  const [r, g, b] = hslToRgb(h, s, l);
  const to = (v: number) => v.toString(16).padStart(2, "0");
  return `#${to(r)}${to(g)}${to(b)}`;
}

export const DEFAULT_THEME = { base: "#101010", accent: "#ff2200" };

/**
 * Derive the full token set from a base + accent hex pair (plus optional
 * Bohemia / RHS mark colours). Surfaces/text are stepped in lightness
 * from the base; hover/active are stepped in lightness from the accent.
 * Marks default to the accent (Bohemia) and a neutral from the base (RHS).
 */
export function deriveTheme(
  base: string,
  accent: string,
  markBohemia?: string,
  markRhs?: string
): Record<string, string> {
  const [bh, bs, bl] = hexToHsl(base);
  const [ah, as, al] = hexToHsl(accent);
  return {
    "--color-base": base,
    "--color-surface": hslToHex(bh, bs, bl + 4.5),
    "--color-surface-raised": hslToHex(bh, bs, bl + 8),
    "--color-border": hslToHex(bh, bs, bl + 14),
    "--color-text-primary": hslToHex(bh, bs, 92),
    "--color-text-secondary": hslToHex(bh, bs, 62),
    "--color-text-tertiary": hslToHex(bh, bs, 42),
    "--color-accent": accent,
    "--color-accent-hover": hslToHex(ah, as, Math.min(72, al + 8)),
    "--color-accent-active": hslToHex(ah, as, Math.max(12, al - 10)),
    // Logo red is #FF0000 (hue 0°). hue-rotate only shifts saturated
    // pixels, so white parts of the logo stay white.
    "--logo-hue": `${ah.toFixed(2)}deg`,
    "--mark-bohemia": markBohemia ?? accent,
    "--mark-rhs": markRhs ?? hslToHex(bh, bs, Math.min(70, bl + 45)),
  };
}
