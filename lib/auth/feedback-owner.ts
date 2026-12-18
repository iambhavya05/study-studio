import { LOCAL_GUEST_USER_ID } from "@/lib/db";
import { isLocalGuestAllowed } from "@/lib/auth/session";
import type { UserProfile } from "@/types/study-studio-v5";

export type FeedbackOwnerCandidate = Pick<UserProfile, "id" | "email" | "role"> & {
  display_name?: string;
  isLocalGuest?: boolean;
};

export class FeedbackForbiddenError extends Error {
  readonly status = 403;
  readonly code = "FORBIDDEN";

  constructor(message = "Only the workspace owner can access this resource.") {
    super(message);
    this.name = "FeedbackForbiddenError";
  }
}

export function getFeedbackOwnerLabel(): string {
  return process.env.FEEDBACK_OWNER_NAME?.trim() || "Bhavya Choudhary";
}

/**
 * Determines whether a user has owner privileges for beta feedback inbox & prompt generation.
 * Never trusts self-registered `display_name`.
 */
export function isFeedbackOwner(
  user: FeedbackOwnerCandidate | null | undefined
): boolean {
  if (!user) return false;

  const role = typeof user.role === "string" ? user.role.trim().toLowerCase() : "";
  if (role === "owner" || role === "admin") {
    return true;
  }

  const configuredOwnerEmail =
    process.env.FEEDBACK_OWNER_EMAIL?.trim().toLowerCase() || "";
  const userEmail =
    typeof user.email === "string" ? user.email.trim().toLowerCase() : "";
  if (configuredOwnerEmail && userEmail && userEmail === configuredOwnerEmail) {
    return true;
  }

  if (isLocalGuestAllowed() && user.id === LOCAL_GUEST_USER_ID) {
    return true;
  }

  return false;
}

export function requireFeedbackOwner(
  user: FeedbackOwnerCandidate | null | undefined
): void {
  if (!isFeedbackOwner(user)) {
    throw new FeedbackForbiddenError();
  }
}
