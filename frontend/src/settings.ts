import type { Lang } from "./i18n";

export type Color = "soft" | "normal" | "vivid";

export const COLORS: Record<Color, { saturation: number; contrast: number }> = {
  soft: { saturation: 0, contrast: 10 },
  normal: { saturation: 15, contrast: 25 },
  vivid: { saturation: 40, contrast: 45 },
};

export type Settings = {
  detect: "server" | "device";
  auto: boolean;
  continuous: boolean;
  color: Color;
  lang: Lang;
};

export const DEFAULTS: Settings = { detect: "server", auto: true, continuous: true, color: "normal", lang: "auto" };

const KEY = "simple-scanner.settings";

export function loadSettings(): Settings {
  try {
    return { ...DEFAULTS, ...JSON.parse(localStorage.getItem(KEY) ?? "{}") };
  } catch {
    return DEFAULTS;
  }
}

export function saveSettings(s: Settings) {
  localStorage.setItem(KEY, JSON.stringify(s));
}

export const strength = (s: Settings) => {
  const c = COLORS[s.color] ?? COLORS.normal;
  return { saturation: c.saturation / 100, contrast: c.contrast / 100 };
};
