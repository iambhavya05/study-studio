export type ColorSchemePreference = "system" | "light" | "dark";

export const COLOR_SCHEME_STORAGE_KEY = "color-scheme";
export const COLOR_SCHEME_CHANGED_EVENT = "study-studio:color-scheme-changed";

export function normalizeColorSchemePreference(
  raw: unknown
): ColorSchemePreference {
  if (raw === "light" || raw === "dark" || raw === "system") {
    return raw;
  }
  return "system";
}

export function isValidColorSchemePreference(
  raw: unknown
): raw is ColorSchemePreference {
  return raw === "system" || raw === "light" || raw === "dark";
}

export function readStoredColorScheme(): ColorSchemePreference {
  if (typeof window === "undefined") return "system";
  try {
    const val = window.localStorage.getItem(COLOR_SCHEME_STORAGE_KEY);
    if (val === "light" || val === "dark") {
      return val;
    }
    return "system";
  } catch {
    return "system";
  }
}

export function resolveSystemDarkMode(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return false;
  }
  try {
    return window.matchMedia("(prefers-color-scheme: dark)").matches;
  } catch {
    return false;
  }
}

export function applyColorSchemeToDocument(
  pref: ColorSchemePreference,
  options: { persistLocal?: boolean } = {}
): void {
  if (typeof document === "undefined") return;
  const persistLocal = options.persistLocal !== false;

  const metaContent = pref === "system" ? "light dark" : pref;
  const meta = document.querySelector('meta[name="color-scheme"]');
  if (meta) {
    meta.setAttribute("content", metaContent);
  }

  if (persistLocal && typeof window !== "undefined") {
    try {
      if (pref === "system") {
        window.localStorage.removeItem(COLOR_SCHEME_STORAGE_KEY);
      } else {
        window.localStorage.setItem(COLOR_SCHEME_STORAGE_KEY, pref);
      }
    } catch {
      // Ignore storage restrictions
    }
  }

  if (typeof window !== "undefined") {
    window.dispatchEvent(
      new CustomEvent<ColorSchemePreference>(COLOR_SCHEME_CHANGED_EVENT, {
        detail: pref,
      })
    );
  }
}
