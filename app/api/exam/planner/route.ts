import { NextRequest, NextResponse, connection } from "next/server";
import { errorResponse } from "@/lib/api-helpers";
import { withUserScope } from "@/lib/auth/guards";
import {
  buildNextBestActionPlan,
  resolveExamProfile,
} from "@/lib/exam/planner";

export async function GET(req: NextRequest) {
  try {
    await connection();
    return await withUserScope(req, async () => {

      const requestedProfileId =
        req.nextUrl.searchParams.get("examProfileId")?.trim() || null;

      const profile = await resolveExamProfile(requestedProfileId);
      if (!profile) {
        return NextResponse.json(
          {
            error: requestedProfileId
              ? `Exam profile "${requestedProfileId}" not found.`
              : "No active exam profile found. Initialize an exam blueprint first.",
          },
          { status: 404 }
        );
      }

      const plan = await buildNextBestActionPlan(profile.id);
      return NextResponse.json(plan);
    });
  } catch (err) {
    return errorResponse(err, 500);
  }
}
