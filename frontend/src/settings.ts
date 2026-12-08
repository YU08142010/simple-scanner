export type Settings = {
  detect: "server" | "device";
  auto: boolean;
  continuous: boolean;
  saturation: number; // 0〜100
  contrast: number; // 0〜100
};

export const DEFAULTS: Settings = { detect: "server", auto: true, continuous: true, saturation: 30, contrast: 35 };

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

export const strength = (s: Settings) => ({ saturation: s.saturation / 100, contrast: s.contrast / 100 });
