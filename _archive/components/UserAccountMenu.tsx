"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";
import { ChevronDown, LogIn, LogOut, User, Users } from "lucide-react";
import type { UserProfile } from "@/types/study-studio-v5";

export interface UserAccountMenuProps {
  initialUser?: UserProfile | null;
  userCount?: number;
  onAuthChanged?: () => void;
}

interface AuthSnapshot {
  user: UserProfile | null;
  userCount: number;
}

function getInitials(displayName: string, email: string): string {
  const source = (displayName || email || "U").trim();
  const words = source.split(/\s+/).filter(Boolean);
  if (words.length >= 2) {
    return `${words[0][0] ?? ""}${words[1][0] ?? ""}`.toUpperCase();
  }
  return source.slice(0, 2).toUpperCase();
}

export function UserAccountMenu({
  initialUser,
  userCount: initialUserCount,
  onAuthChanged,
}: UserAccountMenuProps) {
  const router = useRouter();
  const triggerId = useId();
  const menuId = useId();

  const [fetchedAuth, setFetchedAuth] = useState<AuthSnapshot | null>(null);
  const [hydrateDone, setHydrateDone] = useState(
    initialUser !== undefined && initialUserCount !== undefined
  );
  const [postLogoutOverride, setPostLogoutOverride] = useState<{
    forUserId: string | null;
    snapshot: AuthSnapshot;
  } | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  const [failedAvatarUrl, setFailedAvatarUrl] = useState<string | null>(null);

  const containerRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const focusFirstOnOpenRef = useRef(false);

  const needsHydration =
    initialUser === undefined || initialUserCount === undefined;

  useEffect(() => {
    if (!needsHydration) return;
    let cancelled = false;
    fetch("/api/auth/me", { cache: "no-store" })
      .then((res) => (res.ok ? res.json() : null))
      .then(
        (
          data: {
            user?: UserProfile | null;
            userCount?: number;
          } | null
        ) => {
          if (cancelled) return;
          if (data) {
            setFetchedAuth({
              user: data.user ?? null,
              userCount: typeof data.userCount === "number" ? data.userCount : 0,
            });
          }
          setHydrateDone(true);
        }
      )
      .catch(() => {
        if (!cancelled) {
          setHydrateDone(true);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [needsHydration]);

  const activeOverride =
    postLogoutOverride &&
    postLogoutOverride.forUserId === (initialUser?.id ?? null)
      ? postLogoutOverride.snapshot
      : null;

  const user =
    activeOverride !== null
      ? activeOverride.user
      : initialUser !== undefined
        ? initialUser
        : (fetchedAuth?.user ?? null);

  const userCount =
    activeOverride !== null
      ? activeOverride.userCount
      : initialUserCount !== undefined
        ? initialUserCount
        : fetchedAuth?.userCount;

  const loading = needsHydration && !hydrateDone && activeOverride === null;

  const getMenuItems = useCallback((): HTMLElement[] => {
    if (!menuRef.current) return [];
    return Array.from(
      menuRef.current.querySelectorAll<HTMLElement>('[role="menuitem"]')
    ).filter(
      (el) =>
        !el.hasAttribute("disabled") &&
        el.getAttribute("aria-disabled") !== "true"
    );
  }, []);

  useEffect(() => {
    if (!menuOpen) return;

    if (focusFirstOnOpenRef.current) {
      focusFirstOnOpenRef.current = false;
      const items = getMenuItems();
      items[0]?.focus();
    }

    const handlePointerDown = (event: PointerEvent) => {
      if (
        containerRef.current &&
        event.target instanceof Node &&
        !containerRef.current.contains(event.target)
      ) {
        setMenuOpen(false);
      }
    };

    const handleFocusIn = (event: FocusEvent) => {
      if (
        containerRef.current &&
        event.target instanceof Node &&
        !containerRef.current.contains(event.target)
      ) {
        setMenuOpen(false);
      }
    };

    document.addEventListener("pointerdown", handlePointerDown);
    document.addEventListener("focusin", handleFocusIn);
    return () => {
      document.removeEventListener("pointerdown", handlePointerDown);
      document.removeEventListener("focusin", handleFocusIn);
    };
  }, [getMenuItems, menuOpen]);

  const handleTriggerKeyDown = (e: ReactKeyboardEvent<HTMLButtonElement>) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      focusFirstOnOpenRef.current = true;
      setMenuOpen(true);
    } else if (e.key === "Escape" && menuOpen) {
      e.preventDefault();
      setMenuOpen(false);
    }
  };

  const handleTriggerClick = (e: React.MouseEvent<HTMLButtonElement>) => {
    const nextOpen = !menuOpen;
    if (nextOpen && e.detail === 0) {
      focusFirstOnOpenRef.current = true;
    }
    setMenuOpen(nextOpen);
  };

  const handleMenuKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (e.key === "Escape") {
      e.preventDefault();
      setMenuOpen(false);
      triggerRef.current?.focus();
      return;
    }
    if (e.key === "Tab") {
      setMenuOpen(false);
      return;
    }

    const items = getMenuItems();
    if (items.length === 0) return;

    const currentIndex = items.indexOf(
      document.activeElement as HTMLElement
    );

    if (e.key === "ArrowDown") {
      e.preventDefault();
      const nextIndex =
        currentIndex < 0 ? 0 : (currentIndex + 1) % items.length;
      items[nextIndex]?.focus();
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      const prevIndex =
        currentIndex <= 0 ? items.length - 1 : currentIndex - 1;
      items[prevIndex]?.focus();
    } else if (e.key === "Home") {
      e.preventDefault();
      items[0]?.focus();
    } else if (e.key === "End") {
      e.preventDefault();
      items[items.length - 1]?.focus();
    }
  };

  const handleSignOut = async () => {
    if (signingOut) return;
    setSigningOut(true);
    try {
      await fetch("/api/auth/logout", { method: "POST" });
      setMenuOpen(false);

      let nextSnapshot: AuthSnapshot = {
        user: null,
        userCount: typeof userCount === "number" ? userCount : 1,
      };
      try {
        const meRes = await fetch("/api/auth/me", { cache: "no-store" });
        if (meRes.ok) {
          const meData = (await meRes.json()) as {
            user?: UserProfile | null;
            userCount?: number;
          };
          nextSnapshot = {
            user: meData.user ?? null,
            userCount:
              typeof meData.userCount === "number"
                ? meData.userCount
                : nextSnapshot.userCount,
          };
        }
      } catch {
        // Use fallback snapshot
      }

      setFetchedAuth(nextSnapshot);
      setPostLogoutOverride({
        forUserId: initialUser?.id ?? null,
        snapshot: nextSnapshot,
      });
      onAuthChanged?.();
      router.refresh();
      if (nextSnapshot.userCount > 0 && !nextSnapshot.user) {
        router.push("/login");
      }
    } finally {
      setSigningOut(false);
    }
  };

  if (loading) {
    return (
      <div
        aria-hidden="true"
        className="h-8 w-28 animate-pulse rounded-lg border border-[#e5dfd5] bg-[#f3efe9]"
      />
    );
  }

  if (user) {
    const initials = getInitials(user.display_name, user.email);
    const showAvatarImg = Boolean(
      user.avatar_url && failedAvatarUrl !== user.avatar_url
    );

    return (
      <div ref={containerRef} className="relative">
        <button
          ref={triggerRef}
          id={triggerId}
          type="button"
          aria-haspopup="menu"
          aria-expanded={menuOpen}
          aria-controls={menuOpen ? menuId : undefined}
          onClick={handleTriggerClick}
          onKeyDown={handleTriggerKeyDown}
          className={`inline-flex min-h-[34px] items-center gap-2 rounded-lg border px-2 py-1 text-xs font-medium transition-colors focus-visible:outline-2 focus-visible:outline-[#9a3412] focus-visible:outline-offset-2 ${
            menuOpen
              ? "border-[#9a3412] bg-[#f3efe9] text-[#1c1917]"
              : "border-[#d6cbbd] bg-white text-[#1c1917] hover:bg-[#f3efe9]"
          }`}
        >
          {showAvatarImg ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={user.avatar_url!}
              alt=""
              referrerPolicy="no-referrer"
              onError={() => setFailedAvatarUrl(user.avatar_url ?? null)}
              className="h-5 w-5 rounded-full object-cover"
            />
          ) : (
            <span
              aria-hidden="true"
              className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-[#9a3412] text-[10px] font-semibold text-white"
            >
              {initials}
            </span>
          )}
          <span className="hidden max-w-[120px] truncate sm:inline">
            {user.display_name}
          </span>
          <ChevronDown
            className={`h-3.5 w-3.5 text-[#57534e] transition-transform ${
              menuOpen ? "rotate-180" : ""
            }`}
            aria-hidden="true"
          />
        </button>

        {menuOpen && (
          <div
            ref={menuRef}
            id={menuId}
            role="menu"
            aria-labelledby={triggerId}
            onKeyDown={handleMenuKeyDown}
            className="absolute right-0 z-50 mt-2 w-64 rounded-xl border border-[#e5dfd5] bg-white p-1.5 shadow-lg"
          >
            <div className="px-3 py-2">
              <p className="truncate text-xs font-semibold text-[#1c1917]">
                {user.display_name}
              </p>
              <p className="truncate text-[11px] text-[#57534e]">{user.email}</p>
            </div>

            <hr aria-hidden="true" className="my-1 border-[#e5dfd5]" />

            <Link
              href="/login"
              role="menuitem"
              onClick={() => setMenuOpen(false)}
              onKeyDown={(e) => {
                if (e.key === " ") {
                  e.preventDefault();
                }
              }}
              onKeyUp={(e) => {
                if (e.key === " ") {
                  e.preventDefault();
                  setMenuOpen(false);
                  router.push("/login");
                }
              }}
              className="flex min-h-[36px] w-full items-center gap-2 rounded-lg px-3 py-1.5 text-xs font-medium text-[#1c1917] hover:bg-[#f3efe9] focus-visible:outline-2 focus-visible:outline-[#9a3412] focus-visible:outline-offset-[-2px]"
            >
              <Users className="h-3.5 w-3.5 text-[#57534e]" aria-hidden="true" />
              <span>Switch Account / Sign In</span>
            </Link>

            <button
              type="button"
              role="menuitem"
              aria-disabled={signingOut || undefined}
              onClick={handleSignOut}
              className="flex min-h-[36px] w-full items-center gap-2 rounded-lg px-3 py-1.5 text-left text-xs font-medium text-[#b91c1c] hover:bg-[#fef2f2] aria-disabled:opacity-60 focus-visible:outline-2 focus-visible:outline-[#9a3412] focus-visible:outline-offset-[-2px]"
            >
              <LogOut className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{signingOut ? "Signing out…" : "Sign Out"}</span>
            </button>
          </div>
        )}
      </div>
    );
  }

  if ((userCount ?? 0) === 0) {
    return (
      <div className="inline-flex items-center gap-1.5">
        <span className="inline-flex items-center gap-1 rounded-full border border-[#e5dfd5] bg-[#f3efe9] px-2.5 py-1 text-[11px] font-medium text-[#57534e]">
          <User className="h-3 w-3 text-[#78716c]" aria-hidden="true" />
          <span>Local Guest</span>
        </span>
        <Link
          href="/login"
          className="inline-flex min-h-[32px] items-center gap-1.5 rounded-lg border border-[#d6cbbd] bg-white px-2.5 py-1 text-xs font-medium text-[#1c1917] transition-colors hover:border-[#9a3412]/50 hover:bg-[#f3efe9] focus-visible:outline-2 focus-visible:outline-[#9a3412] focus-visible:outline-offset-2"
        >
          <LogIn className="h-3.5 w-3.5 text-[#9a3412]" aria-hidden="true" />
          <span>Create Account / Sign In</span>
        </Link>
      </div>
    );
  }

  return (
    <Link
      href="/login"
      className="inline-flex min-h-[34px] items-center gap-1.5 rounded-lg bg-[#9a3412] px-3 py-1.5 text-xs font-medium text-white transition-colors hover:bg-[#7c2d12] focus-visible:outline-2 focus-visible:outline-[#9a3412] focus-visible:outline-offset-2"
    >
      <LogIn className="h-3.5 w-3.5" aria-hidden="true" />
      <span>Sign In</span>
    </Link>
  );
}
