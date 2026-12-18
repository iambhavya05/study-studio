import { NextRequest, NextResponse, connection } from "next/server";
import { errorResponse } from "@/lib/api-helpers";
import { withUserScope } from "@/lib/auth/guards";
import {
  draftExamBlueprintFromPrompt,
  getActiveOrDefaultExamProfile,
  getExamProfileById,
  getExamProfileBySlug,
  listExamProfiles,
  saveConfirmedBlueprint,
  updateExamProfileConfig,
  type ConfirmBlueprintEdgeInput,
  type ConfirmBlueprintInput,
  type ConfirmBlueprintNodeInput,
  type ExamBlueprintDraft,
} from "@/lib/exam/blueprint";
import type { ExamConfig, ExamProfile } from "@/lib/exam/types";

export async function GET(req: NextRequest) {
  try {
    try {
      await connection();
    } catch (err) {
      if (
        !(err instanceof Error && err.message.includes("outside a request scope"))
      ) {
        throw err;
      }
    }
    return await withUserScope(req, async () => {

      const defaultProfile = await getActiveOrDefaultExamProfile();
      const profiles = await listExamProfiles();

      const profileId = req.nextUrl.searchParams.get("profileId")?.trim() || "";
      const slug = req.nextUrl.searchParams.get("slug")?.trim() || "";

      let activeProfile: ExamProfile | null = defaultProfile;
      if (profileId) {
        activeProfile = await getExamProfileById(profileId);
        if (!activeProfile) {
          return NextResponse.json(
            { error: `Exam profile "${profileId}" not found.` },
            { status: 404 }
          );
        }
      } else if (slug) {
        activeProfile = await getExamProfileBySlug(slug);
        if (!activeProfile) {
          return NextResponse.json(
            { error: `Exam profile with slug "${slug}" not found.` },
            { status: 404 }
          );
        }
      }

      return NextResponse.json({
        profiles,
        activeProfile,
      });
    });
  } catch (err) {
    return errorResponse(err, 500);
  }
}

export async function POST(req: NextRequest) {
  try {
    return await withUserScope(req, async () => {
      const body = (await req.json()) as {
        action?: string;
        // draft params
        examName?: string;
        notificationText?: string;
        sourceUrl?: string;
        cycleYear?: number;
        // confirm params
        draft?: ExamBlueprintDraft;
        profile?: Partial<ExamProfile> & { name: string };
        nodes?: ConfirmBlueprintNodeInput[];
        edges?: ConfirmBlueprintEdgeInput[];
        // update_config params
        profileId?: string;
        config?: Partial<ExamConfig>;
        name?: string;
        conducting_body?: string;
        cycle_year?: number;
        exam_date?: string | null;
        application_deadline?: string | null;
        is_recurring?: boolean;
      };

      const action = (body.action || "").trim();

      if (action === "draft") {
        if (!body.examName || typeof body.examName !== "string" || !body.examName.trim()) {
          return NextResponse.json(
            { error: "examName is required to draft an exam blueprint." },
            { status: 400 }
          );
        }

        const draft = await draftExamBlueprintFromPrompt({
          examName: body.examName,
          notificationText:
            typeof body.notificationText === "string"
              ? body.notificationText
              : undefined,
          sourceUrl:
            typeof body.sourceUrl === "string" ? body.sourceUrl : undefined,
          cycleYear:
            typeof body.cycleYear === "number" ? body.cycleYear : undefined,
        });

        return NextResponse.json({
          draft,
          requiresConfirmation: true,
        });
      }

      if (action === "confirm") {
        const source = body.draft ?? body;
        const profileInput = source.profile;
        const nodesInput = source.nodes;
        const edgesInput = source.edges;

        if (!profileInput || !profileInput.name?.trim()) {
          return NextResponse.json(
            { error: "Confirmed blueprint must include a profile with a name." },
            { status: 400 }
          );
        }
        if (!Array.isArray(nodesInput) || nodesInput.length === 0) {
          return NextResponse.json(
            { error: "Confirmed blueprint must include at least one learning node." },
            { status: 400 }
          );
        }

        // Preserve field_provenance if supplied at draft top-level
        if (
          body.draft?.field_provenance &&
          profileInput.config &&
          !profileInput.config.field_provenance
        ) {
          profileInput.config = {
            ...profileInput.config,
            field_provenance: body.draft.field_provenance,
          };
        }

        const confirmPayload: ConfirmBlueprintInput = {
          profile: profileInput,
          nodes: nodesInput,
          edges: Array.isArray(edgesInput) ? edgesInput : [],
        };

        const saved = await saveConfirmedBlueprint(confirmPayload);
        return NextResponse.json(saved, { status: 201 });
      }

      if (action === "update_config") {
        const profileId = (body.profileId || "").trim();
        if (!profileId) {
          return NextResponse.json(
            { error: "profileId is required for update_config." },
            { status: 400 }
          );
        }

        const updatedProfile = await updateExamProfileConfig(profileId, {
          config: body.config,
          name: body.name,
          conducting_body: body.conducting_body,
          cycle_year: body.cycle_year,
          exam_date: body.exam_date,
          application_deadline: body.application_deadline,
          is_recurring: body.is_recurring,
        });

        return NextResponse.json({ profile: updatedProfile });
      }

      return NextResponse.json(
        {
          error:
            "Invalid action. Expected 'draft', 'confirm', or 'update_config'.",
        },
        { status: 400 }
      );
    });
  } catch (err) {
    return errorResponse(err, 400);
  }
}
