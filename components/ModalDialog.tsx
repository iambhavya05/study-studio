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
  /**
   * When true (default), clicking the backdrop dismisses the dialog (`closedby="any"`).
   * Set to false for multi-step wizards, uploads, and long forms so accidental outside clicks
   * or switching windows/tabs never dismisses in-progress work (`closedby="closerequest"`).
   */
  closeOnBackdrop?: boolean;
  children: ReactNode;
}

export function ModalDialog({
  open,
  onClose,
  title,
  subtitle,
  maxWidthClass = "max-w-xl",
  scrollableBody = true,
  closeOnBackdrop = true,
  children,
}: ModalDialogProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const onCloseRef = useRef(onClose);
  const titleId = useId();

  useLayoutEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  useLayoutEffect(() => {
    const el = dialogRef.current;
    if (!el) return;

    const handleClose = () => {
      el.returnValue = "";
      onCloseRef.current();
    };
    el.addEventListener("close", handleClose);

    // Fallback light-dismiss for browsers lacking <dialog closedby="any">
    let cleanupLightDismiss: (() => void) | undefined;
    if (closeOnBackdrop && !("closedBy" in HTMLDialogElement.prototype)) {
      let pressedOutside = false;
      const isOutside = (e: PointerEvent) => {
        const targetEl = e.target as Element | null;
        if (targetEl?.closest?.("[data-feedback-ignore='true']")) {
          return false;
        }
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
  }, [closeOnBackdrop]);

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
      {...({ closedby: closeOnBackdrop ? "any" : "closerequest" } as Record<
        string,
        string
      >)}
      onScroll={(e) => {
        if (e.currentTarget.scrollTop !== 0) e.currentTarget.scrollTop = 0;
        if (e.currentTarget.scrollLeft !== 0) e.currentTarget.scrollLeft = 0;
      }}
      className={`w-[calc(100vw-2rem)] ${maxWidthClass} overflow-clip`}
    >
      <div className="flex min-h-0 w-full flex-1 flex-col overflow-hidden bg-white">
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
