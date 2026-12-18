"use client";

import { useCallback, useSyncExternalStore } from "react";
import {
  getLayoutPrefsServerSnapshot,
  getLayoutPrefsSnapshot,
  normalizeLayoutPrefs,
  subscribeLayoutPrefs,
  writeLayoutPrefs,
  type StudyStudioLayoutPrefs,
} from "@/lib/ui/layout-prefs";

export type { StudyStudioLayoutPrefs };

export type LayoutPrefsUpdater =
  | Partial<StudyStudioLayoutPrefs>
  | ((
      prev: StudyStudioLayoutPrefs
    ) => Partial<StudyStudioLayoutPrefs> | StudyStudioLayoutPrefs);

export function useLayoutPrefs(): [
  StudyStudioLayoutPrefs,
  (updater: LayoutPrefsUpdater) => void,
] {
  const prefs = useSyncExternalStore(
    subscribeLayoutPrefs,
    getLayoutPrefsSnapshot,
    getLayoutPrefsServerSnapshot
  );

  const updatePrefs = useCallback((updater: LayoutPrefsUpdater) => {
    const current = getLayoutPrefsSnapshot();
    const patch = typeof updater === "function" ? updater(current) : updater;
    const next = normalizeLayoutPrefs({
      ...current,
      ...patch,
    });

    if (
      next.studyPulseOpen === current.studyPulseOpen &&
      next.paletteOpen === current.paletteOpen &&
      next.focusMode === current.focusMode
    ) {
      return;
    }

    writeLayoutPrefs(next);
  }, []);

  return [prefs, updatePrefs];
}
