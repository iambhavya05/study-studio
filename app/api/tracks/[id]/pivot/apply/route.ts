import { NextRequest, NextResponse } from "next/server";
import { errorResponse } from "@/lib/api-helpers";
import { withTrackAccess } from "@/lib/auth/guards";
import { applyDynamicPivot } from "@/lib/exam/dynamic-pivot";
import type {
  FairReviewFactorKey,
  FairReviewFactorValue,
  FairReviewFactors,
  PivotStrategy,
} from "@/types/study-studio-v6-6";

const VALID_STRATEGIES = new Set<PivotStrategy>([
  "compress",
  "reallocate",
  "re_sequence",
]);

const VALID_FACTOR_KEYS = new Set<FairReviewFactorKey>([
  "effort",
  "capability",
  "resources",
  "externalDependencies",
  "objectiveClarity",
  "changedCircumstances",
]);

function validateFairReviewFactors(
  raw: unknown
): { ok: true; value: Partial<FairReviewFactors> | undefined } | { ok: false; error: string } {
  if (raw === undefined || raw === null) {
    return { ok: true, value: undefined };
  }
  if (typeof raw !== "object" || Array.isArray(raw)) {
    return {
      ok: false,
      error: "fairReviewFactors must be an object mapping factor keys to booleans or details.",
    };
  }

  const record = raw as Record<string, unknown>;
  const cleaned: Partial<FairReviewFactors> = {};

  for (const [key, val] of Object.entries(record)) {
    if (key === "summary") {
      if (val !== undefined && val !== null) {
        if (typeof val !== "string") {
          return {
            ok: false,
            error: "fairReviewFactors.summary must be a string.",
          };
        }
        cleaned.summary = val.trim();
      }
      continue;
    }

    if (!VALID_FACTOR_KEYS.has(key as FairReviewFactorKey)) {
      return {
        ok: false,
        error: `Unknown fairReviewFactors key: '${key}'.`,
      };
    }

    if (typeof val === "boolean") {
      cleaned[key as FairReviewFactorKey] = val;
      continue;
    }

    if (typeof val === "object" && val !== null && !Array.isArray(val)) {
      const detail = val as Record<string, unknown>;
      if (typeof detail.selected !== "boolean") {
        return {
          ok: false,
          error: `fairReviewFactors.${key}.selected must be a boolean.`,
        };
      }
      if (
        detail.score !== undefined &&
        (typeof detail.score !== "number" || !Number.isFinite(detail.score))
      ) {
        return {
          ok: false,
          error: `fairReviewFactors.${key}.score must be a finite number.`,
        };
      }
      if (detail.note !== undefined && typeof detail.note !== "string") {
        return {
          ok: false,
          error: `fairReviewFactors.${key}.note must be a string.`,
        };
      }
      const normalizedDetail: FairReviewFactorValue = {
        selected: detail.selected,
        ...(detail.score !== undefined ? { score: detail.score } : {}),
        ...(detail.note !== undefined ? { note: detail.note.trim() } : {}),
      };
      cleaned[key as FairReviewFactorKey] = normalizedDetail;
      continue;
    }

    return {
      ok: false,
      error: `fairReviewFactors.${key} must be a boolean or { selected, score?, note? }.`,
    };
  }

  return { ok: true, value: cleaned };
}

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await context.params;
    return await withTrackAccess(req, id, async ({ track }) => {
      const rawBody = (await req.json().catch(() => null)) as {
        strategy?: unknown;
        objectiveId?: unknown;
        fairReviewFactors?: unknown;
        triggerReason?: unknown;
        customDailyMinutesWeekday?: unknown;
        customDailyMinutesWeekend?: unknown;
        customTargetDate?: unknown;
      } | null;

      if (!rawBody || typeof rawBody !== "object") {
        return NextResponse.json(
          { error: "Request body must be a JSON object." },
          { status: 400 }
        );
      }

      if (
        typeof rawBody.strategy !== "string" ||
        !VALID_STRATEGIES.has(rawBody.strategy as PivotStrategy)
      ) {
        return NextResponse.json(
          {
            error:
              "Invalid strategy. Must be 'compress', 'reallocate', or 're_sequence'.",
          },
          { status: 400 }
        );
      }

      const factorValidation = validateFairReviewFactors(
        rawBody.fairReviewFactors
      );
      if (!factorValidation.ok) {
        return NextResponse.json(
          { error: factorValidation.error },
          { status: 400 }
        );
      }

      const objectiveId =
        typeof rawBody.objectiveId === "string" &&
        rawBody.objectiveId.trim().length > 0
          ? rawBody.objectiveId.trim()
          : undefined;

      const triggerReason =
        typeof rawBody.triggerReason === "string" &&
        rawBody.triggerReason.trim().length > 0
          ? rawBody.triggerReason.trim()
          : undefined;

      let customDailyMinutesWeekday: number | undefined;
      if (
        rawBody.customDailyMinutesWeekday !== undefined &&
        rawBody.customDailyMinutesWeekday !== null
      ) {
        if (
          typeof rawBody.customDailyMinutesWeekday !== "number" ||
          !Number.isFinite(rawBody.customDailyMinutesWeekday) ||
          rawBody.customDailyMinutesWeekday <= 0
        ) {
          return NextResponse.json(
            {
              error:
                "customDailyMinutesWeekday must be a positive finite number.",
            },
            { status: 400 }
          );
        }
        customDailyMinutesWeekday = Math.round(rawBody.customDailyMinutesWeekday);
      }

      let customDailyMinutesWeekend: number | undefined;
      if (
        rawBody.customDailyMinutesWeekend !== undefined &&
        rawBody.customDailyMinutesWeekend !== null
      ) {
        if (
          typeof rawBody.customDailyMinutesWeekend !== "number" ||
          !Number.isFinite(rawBody.customDailyMinutesWeekend) ||
          rawBody.customDailyMinutesWeekend <= 0
        ) {
          return NextResponse.json(
            {
              error:
                "customDailyMinutesWeekend must be a positive finite number.",
            },
            { status: 400 }
          );
        }
        customDailyMinutesWeekend = Math.round(rawBody.customDailyMinutesWeekend);
      }

      let customTargetDate: string | undefined;
      if (
        rawBody.customTargetDate !== undefined &&
        rawBody.customTargetDate !== null
      ) {
        if (typeof rawBody.customTargetDate !== "string") {
          return NextResponse.json(
            { error: "customTargetDate must be a YYYY-MM-DD string." },
            { status: 400 }
          );
        }
        const trimmed = rawBody.customTargetDate.trim();
        if (trimmed.length > 0) {
          if (!/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
            return NextResponse.json(
              { error: "customTargetDate must be a valid YYYY-MM-DD date." },
              { status: 400 }
            );
          }
          customTargetDate = trimmed;
        }
      }

      const result = await applyDynamicPivot({
        trackId: track.id,
        strategy: rawBody.strategy as PivotStrategy,
        objectiveId,
        fairReviewFactors: factorValidation.value,
        triggerReason,
        customDailyMinutesWeekday,
        customDailyMinutesWeekend,
        customTargetDate,
      });

      return NextResponse.json(result, { status: 201 });
    });
  } catch (err) {
    return errorResponse(err, 400);
  }
}
