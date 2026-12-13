"use client";

import { useId, useLayoutEffect, useRef, type ReactNode } from "react";
import { X } from "lucide-react";

interface ModalDialogProps {
  open: boolean;
  onClose: () => void;
  title: string;
  subtitle?: string;
  maxWidthClass?: string;
  scrollableBody?: boolean;
  children: ReactNode;
}

export function ModalDialog({
  open,
  onClose,
  title,
  subtitle,
  maxWidthClass = "max-w-xl",
  scrollableBody = true,
  children,
}: ModalDialogProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const titleId = useId();

  useLayoutEffect(() => {
    const el = dialogRef.current;
    if (!el) return;

    const handleClose = () => {
      el.returnValue = "";
      onClose();
    };
    el.addEventListener("close", handleClose);

    // Fallback light-dismiss for browsers lacking <dialog closedby="any">
    let cleanupLightDismiss: (() => void) | undefined;
    if (!("closedBy" in HTMLDialogElement.prototype)) {
      let pressedOutside = false;
      const isOutside = (e: PointerEvent) => {
        const r = el.getBoundingClientRect();
        return (
          e.clientX < r.left ||
          e.clientX > r.right ||
          e.clientY < r.top ||
          e.clientY > r.bottom
        );
      };
      const onDown = (e: PointerEvent) => {
        pressedOutside = isOutside(e);
      };
      const onUp = (e: PointerEvent) => {
        if (pressedOutside && isOutside(e)) {
          el.close();
        }
        pressedOutside = false;
      };
      el.addEventListener("pointerdown", onDown);
      el.addEventListener("pointerup", onUp);
      cleanupLightDismiss = () => {
        el.removeEventListener("pointerdown", onDown);
        el.removeEventListener("pointerup", onUp);
      };
    }

    return () => {
      el.removeEventListener("close", handleClose);
      cleanupLightDismiss?.();
    };
  }, [onClose]);

  useLayoutEffect(() => {
    const el = dialogRef.current;
    if (!el) return;

    if (open) {
      if (!el.open) {
        el.showModal();
      }
    } else if (el.open) {
      el.close();
    }

    return () => {
      if (el.open) {
        el.close();
      }
    };
  }, [open]);

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby={titleId}
      {...({ closedby: "any" } as Record<string, string>)}
      className={`w-[calc(100vw-2rem)] ${maxWidthClass} overflow-hidden`}
    >
      <div className="flex max-h-[85vh] flex-col overflow-hidden bg-white">
        <header className="flex shrink-0 items-start justify-between gap-4 border-b border-[#e5dfd5] px-6 py-4">
          <div>
            <h1
              id={titleId}
              className="text-base font-semibold tracking-tight text-[#1c1917]"
              style={{ textWrap: "balance" }}
            >
              {title}
            </h1>
            {subtitle && (
              <p className="mt-0.5 text-xs text-[#57534e]">{subtitle}</p>
            )}
          </div>
          <button
            type="button"
            onClick={() => dialogRef.current?.close()}
            aria-label="Close dialog"
            className="rounded-md p-1.5 text-[#57534e] transition-colors hover:bg-[#f3efe9] hover:text-[#1c1917]"
          >
            <X className="h-4 w-4" />
          </button>
        </header>
        {scrollableBody ? (
          <div className="flex-1 overflow-y-auto px-6 py-4">{children}</div>
        ) : (
          <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
            {children}
          </div>
        )}
      </div>
    </dialog>
  );
}
