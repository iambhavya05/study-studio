import { NextRequest, NextResponse } from "next/server";
import { connection } from "next/server";
import {
  createLiveSession,
  getSetting,
  listChunksBySubject,
  listLiveSessionsBySubject,
} from "@/lib/db";
import { filterActiveChunksForSubject } from "@/lib/materials/store";
import { aiProvider } from "@/lib/ai/provider";
import {
  getActiveOrDefaultExamProfile,
  getLearningNodeById,
} from "@/lib/exam/blueprint";
import { getProvenanceBlocksForNode } from "@/lib/exam/ingestion-mapper";
import { buildTeachToMasterSystemPrompt } from "@/lib/exam/teach-to-master";
import {
  defaultSimulationRoleForDomain,
  isValidBloomLevel,
  isValidLanguageMode,
  SIMULATION_PERSONA_MAP,
} from "@/lib/domains";
import { errorResponse } from "@/lib/api-helpers";
import { assertSubjectOwnership, withUserScope } from "@/lib/auth/guards";
import type {
  BloomLevel,
  EvaluationDifficulty,
  LanguageMode,
  LiveSessionType,
  SimulationRole,
} from "@/lib/types";

export async function GET(req: NextRequest) {
  try {
    await connection();
    const subjectId = req.nextUrl.searchParams.get("subjectId");
    if (!subjectId) {
      return NextResponse.json(
        { error: "subjectId query parameter is required." },
        { status: 400 }
      );
    }
    return await withUserScope(req, ({ scope }) => {
      assertSubjectOwnership(subjectId, scope);
      return NextResponse.json({
        sessions: listLiveSessionsBySubject(subjectId),
      });
    });
  } catch (err) {
    return errorResponse(err, 401);
  }
}

export async function POST(req: NextRequest) {
  try {
    return await withUserScope(req, async ({ scope }) => {
      const body = (await req.json()) as {
        subject_id?: string;
        chunk_id?: string | null;
        session_type?: LiveSessionType;
        simulation_role?: SimulationRole | null;
        syllabus_chunk_ids?: string[];
        bloom_levels?: string[];
        difficulty?: EvaluationDifficulty;
        language_mode?: string;
        planned_duration_min?: number;
        whole_chapter?: boolean;
        preset?: "standard" | "teach_to_master";
        node_id?: string | null;
      };

      if (!body.subject_id) {
        return NextResponse.json(
          { error: "subject_id is required." },
          { status: 400 }
        );
      }

      const subject = assertSubjectOwnership(body.subject_id, scope);

    const sessionType: LiveSessionType =
      body.session_type === "interview" || body.session_type === "simulation"
        ? body.session_type
        : "study_live_chat";

    const allChunks = listChunksBySubject(subject.id);
    const activeChunks = filterActiveChunksForSubject(subject.id, allChunks);
    const activeChunkMap = new Map(activeChunks.map((c) => [c.id, c]));
    const allChunkMap = new Map(allChunks.map((c) => [c.id, c]));

    const requestedIds = (body.syllabus_chunk_ids || []).filter((id) =>
      allChunkMap.has(id)
    );
    let syllabusIds: string[] = requestedIds.filter((id) =>
      activeChunkMap.has(id)
    );

    if (requestedIds.length > 0 && syllabusIds.length === 0) {
      return NextResponse.json(
        {
          error:
            "All selected syllabus chunks belong to disabled study materials. Enable at least one material in Study Material Manager.",
        },
        { status: 400 }
      );
    }

    if (syllabusIds.length === 0 && body.chunk_id) {
      if (activeChunkMap.has(body.chunk_id)) {
        const target = activeChunkMap.get(body.chunk_id)!;
        if (body.whole_chapter) {
          syllabusIds = activeChunks
            .filter((c) => c.chapter_title === target.chapter_title)
            .map((c) => c.id);
        } else {
          syllabusIds = [target.id];
        }
      } else if (allChunkMap.has(body.chunk_id)) {
        return NextResponse.json(
          {
            error:
              "This study material is disabled in Study Material Manager. Enable it to start a Live Voice or Interview session.",
          },
          { status: 400 }
        );
      }
    }

    if (syllabusIds.length === 0 && activeChunks.length > 0) {
      syllabusIds = [activeChunks[0].id];
    }

    if (syllabusIds.length === 0) {
      return NextResponse.json(
        {
          error:
            "No active study material chunks are available for this session. Enable or add a study material first.",
        },
        { status: 400 }
      );
    }

    const isTeachToMaster = body.preset === "teach_to_master";
    const teachNodeId =
      typeof body.node_id === "string" && body.node_id.trim()
        ? body.node_id.trim()
        : null;

    const simulationRole: SimulationRole | null = isTeachToMaster
      ? ((teachNodeId
          ? `teach_to_master:${teachNodeId}`
          : "teach_to_master") as unknown as SimulationRole)
      : sessionType === "study_live_chat"
        ? null
        : body.simulation_role && body.simulation_role in SIMULATION_PERSONA_MAP
          ? body.simulation_role
          : defaultSimulationRoleForDomain(subject.domain_category);

    const bloomLevels: BloomLevel[] = (body.bloom_levels || []).filter(
      isValidBloomLevel
    );
    const effectiveBlooms: BloomLevel[] =
      bloomLevels.length > 0
        ? bloomLevels
        : ["understand", "apply", "analyze"];

    const difficulty: EvaluationDifficulty =
      body.difficulty === "easy" || body.difficulty === "hard"
        ? body.difficulty
        : "medium";

    const fallbackLang = (getSetting("default_language") ||
      "english") as LanguageMode;
    const languageMode: LanguageMode = isValidLanguageMode(body.language_mode)
      ? body.language_mode
      : fallbackLang;

    const plannedDurationSec = Math.min(
      3600,
      Math.max(60, Math.round((Number(body.planned_duration_min) || 5) * 60))
    );

    const session = createLiveSession({
      subject_id: subject.id,
      chunk_id: body.chunk_id ?? syllabusIds[0] ?? null,
      session_type: sessionType,
      simulation_role: simulationRole,
      syllabus_chunk_ids: syllabusIds,
      bloom_levels: effectiveBlooms,
      difficulty,
      language_mode: languageMode,
      planned_duration_sec: plannedDurationSec,
    });

    const groundedChunks = activeChunks.filter((c) => syllabusIds.includes(c.id));
    let systemPrompt = "";
    if (isTeachToMaster) {
      const profile = getActiveOrDefaultExamProfile();
      const node =
        (teachNodeId ? getLearningNodeById(teachNodeId) : null) ?? {
          id: groundedChunks[0]?.id ?? subject.id,
          exam_profile_id: profile?.id ?? "",
          parent_id: null,
          kind: "competency" as const,
          section_key: subject.title,
          title: groundedChunks[0]?.topic_title || subject.title,
          description: subject.objective,
          exam_weightage: 10,
          required_bloom_level: "analyze",
          estimated_minutes: 15,
          sort_order: 0,
        };
      const provBlocks = teachNodeId ? getProvenanceBlocksForNode(teachNodeId) : [];
      const refText =
        provBlocks.length > 0
          ? provBlocks
              .slice(0, 3)
              .map((b) => b.cleaned_text || b.assembled_markdown)
              .join("\n\n")
          : groundedChunks.map((c) => c.content_markdown).join("\n\n");
      systemPrompt = buildTeachToMasterSystemPrompt({
        examName: profile?.name || subject.title,
        node,
        referenceSummary: refText,
      });
    } else {
      systemPrompt = aiProvider.buildLiveSessionSystemPrompt({
        sessionType,
        simulationRole,
        subjectTitle: subject.title,
        subjectObjective: subject.objective,
        domain: subject.domain_category,
        languageMode,
        difficulty,
        bloomLevels: effectiveBlooms,
        chunks: groundedChunks,
        plannedDurationSec,
      });
    }

    return NextResponse.json({ session, systemPrompt }, { status: 201 });
    });
  } catch (err) {
    return errorResponse(err, 400);
  }
}
