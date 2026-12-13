"use client";

import { Check } from "lucide-react";
import {
  VIBGYOR_PALETTE_LIST,
  type VibgyorColor,
} from "@/types/study-studio-v4";

export interface VibgyorHighlightToolbarProps {
  onSelectColor: (color: VibgyorColor) => void;
  busy?: boolean;
  activeColor?: VibgyorColor | null;
  size?: "sm" | "md";
  className?: string;
}

export function VibgyorHighlightToolbar({
  onSelectColor,
  busy = false,
  activeColor = null,
  size = "md",
  className = "",
}: VibgyorHighlightToolbarProps) {
  const swatchSizeClass = size === "sm" ? "h-5 w-5" : "h-6 w-6";
  const iconSizeClass = size === "sm" ? "h-3 w-3" : "h-3.5 w-3.5";

  return (
    <div
      role="group"
      aria-label="VIBGYOR highlight colors"
      className={`inline-flex items-center gap-1.5 ${className}`}
    >
      {VIBGYOR_PALETTE_LIST.map((entry) => {
        const isSelected = activeColor === entry.id;
        return (
          <button
            key={entry.id}
            type="button"
            disabled={busy}
            onClick={() => onSelectColor(entry.id)}
            aria-label={`Highlight ${entry.label}`}
            aria-pressed={isSelected}
            title={`${entry.label} highlight`}
            style={{
              backgroundColor: entry.hex,
              borderColor: isSelected ? "#ffffff" : entry.borderHex,
              boxShadow: isSelected
                ? `0 0 0 2px ${entry.ringHex}`
                : undefined,
            }}
            className={`inline-flex ${swatchSizeClass} shrink-0 items-center justify-center rounded-full border transition-transform hover:scale-110 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#9a3412] focus-visible:ring-offset-1 disabled:cursor-not-allowed disabled:opacity-50`}
          >
            {isSelected && (
              <Check
                className={`${iconSizeClass} text-white drop-shadow-[0_1px_1px_rgba(0,0,0,0.45)]`}
                strokeWidth={3}
              />
            )}
          </button>
        );
      })}
    </div>
  );
}
