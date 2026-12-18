export const LAYOUT_PREFS_STORAGE_KEY = "study_studio_layout_prefs_v1";
export const LAYOUT_PREFS_CHANGED_EVENT = "study-studio:layout-prefs-changed";

export interface StudyStudioLayoutPrefs {
  studyPulseOpen: boolean;
  paletteOpen: boolean;
  focusMode: boolean;
}

export const DEFAULT_LAYOUT_PREFS: StudyStudioLayoutPrefs = {
  studyPulseOpen: false,
  paletteOpen: true,
  focusMode: false,
};

// Cache the last parsed snapshot at module scope so useSyncExternalStore
// receives a referentially stable object when localStorage has not changed.
let cachedSnapshot: {
  raw: string | null;
  parsed: StudyStudioLayoutPrefs;
} = {
  raw: null,
  parsed: DEFAULT_LAYOUT_PREFS,
};

export function normalizeLayoutPrefs(raw: unknown): StudyStudioLayoutPrefs {
  if (!raw || typeof raw !== "object") {
    return DEFAULT_LAYOUT_PREFS;
  }

  const candidate = raw as Record<string, unknown>;
  const studyPulseOpen =
    typeof candidate.studyPulseOpen === "boolean"
      ? candidate.studyPulseOpen
      : DEFAULT_LAYOUT_PREFS.studyPulseOpen;
  const paletteOpen =
    typeof candidate.paletteOpen === "boolean"
      ? candidate.paletteOpen
      : DEFAULT_LAYOUT_PREFS.paletteOpen;
  const focusMode =
    typeof candidate.focusMode === "boolean"
      ? candidate.focusMode
      : DEFAULT_LAYOUT_PREFS.focusMode;

  if (
    studyPulseOpen === DEFAULT_LAYOUT_PREFS.studyPulseOpen &&
    paletteOpen === DEFAULT_LAYOUT_PREFS.paletteOpen &&
    focusMode === DEFAULT_LAYOUT_PREFS.focusMode
  ) {
    return DEFAULT_LAYOUT_PREFS;
  }

  return {
    studyPulseOpen,
    paletteOpen,
    focusMode,
  };
}

export function getLayoutPrefsSnapshot(): StudyStudioLayoutPrefs {
  if (typeof window === "undefined") {
    return DEFAULT_LAYOUT_PREFS;
  }

  let raw: string | null = null;
  try {
    raw = window.localStorage.getItem(LAYOUT_PREFS_STORAGE_KEY);
  } catch {
    return cachedSnapshot.parsed;
  }

  if (raw === cachedSnapshot.raw) {
    return cachedSnapshot.parsed;
  }

  if (raw === null) {
    cachedSnapshot = { raw: null, parsed: DEFAULT_LAYOUT_PREFS };
    return cachedSnapshot.parsed;
  }

  try {
    const parsed = normalizeLayoutPrefs(JSON.parse(raw));
    cachedSnapshot = { raw, parsed };
    return cachedSnapshot.parsed;
  } catch {
    cachedSnapshot = { raw, parsed: DEFAULT_LAYOUT_PREFS };
    return cachedSnapshot.parsed;
  }
}

export function getLayoutPrefsServerSnapshot(): StudyStudioLayoutPrefs {
  return DEFAULT_LAYOUT_PREFS;
}

export function writeLayoutPrefs(
  next: StudyStudioLayoutPrefs
): StudyStudioLayoutPrefs {
  const normalized = normalizeLayoutPrefs(next);
  const serialized = JSON.stringify(normalized);

  if (typeof window !== "undefined") {
    let currentRaw: string | null = null;
    try {
      window.localStorage.setItem(LAYOUT_PREFS_STORAGE_KEY, serialized);
      cachedSnapshot = { raw: serialized, parsed: normalized };
    } catch {
      try {
        currentRaw = window.localStorage.getItem(LAYOUT_PREFS_STORAGE_KEY);
      } catch {
        currentRaw = null;
      }
      cachedSnapshot = { raw: currentRaw, parsed: normalized };
    }
    window.dispatchEvent(new CustomEvent(LAYOUT_PREFS_CHANGED_EVENT));
  } else {
    cachedSnapshot = { raw: serialized, parsed: normalized };
  }

  return normalized;
}

export function subscribeLayoutPrefs(onStoreChange: () => void): () => void {
  if (typeof window === "undefined") {
    return () => {};
  }

  const handleStorage = (event: StorageEvent) => {
    if (event.key === null || event.key === LAYOUT_PREFS_STORAGE_KEY) {
      onStoreChange();
    }
  };

  const handleLocalUpdate = () => {
    onStoreChange();
  };

  window.addEventListener("storage", handleStorage);
  window.addEventListener(LAYOUT_PREFS_CHANGED_EVENT, handleLocalUpdate);

  return () => {
    window.removeEventListener("storage", handleStorage);
    window.removeEventListener(LAYOUT_PREFS_CHANGED_EVENT, handleLocalUpdate);
  };
}
