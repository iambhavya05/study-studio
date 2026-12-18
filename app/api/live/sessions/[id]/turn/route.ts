import { NextRequest, NextResponse } from "next/server";
import {
  appendLiveTurn,
  getLiveSessionWithTurns,
  getSubject,
  listChunksBySubject,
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
  MAX_AUDIO_UPLOAD_BYTES,
  UploadValidationError,
  validateAudioUpload,
} from "@/lib/ingestion/extractors";
import { errorResponse } from "@/lib/api-helpers";
import { assertLiveSessionOwnership, withUserScope } from "@/lib/auth/guards";
import type { LiveSession, Subject } from "@/lib/types";

async function buildActiveSessionPrompt(
  subject: Subject,
  session: LiveSession
): Promise<string | null> {
  const allChunks = await listChunksBySubject(subject.id);
  const activeChunks = await filterActiveChunksForSubject(subject.id, allChunks);
  const grounded = activeChunks.filter((c) =>
    session.syllabus_chunk_ids.includes(c.id)
  );
  if (grounded.length === 0) {
    return null;
  }
  const rawRole = String(session.simulation_role || "");
  if (rawRole === "teach_to_master" || rawRole.startsWith("teach_to_master:")) {
    const profile = await getActiveOrDefaultExamProfile();
    const teachNodeId = rawRole.startsWith("teach_to_master:")
      ? rawRole.slice("teach_to_master:".length)
      : null;
    const node =
      (teachNodeId ? await getLearningNodeById(teachNodeId) : null) ?? {
        id: grounded[0]?.id ?? subject.id,
        exam_profile_id: profile?.id ?? "",
        parent_id: null,
        kind: "competency" as const,
        section_key: subject.title,
        title: grounded[0]?.topic_title || subject.title,
        description: subject.objective,
        exam_weightage: 10,
        required_bloom_level: "analyze",
        estimated_minutes: 15,
        sort_order: 0,
      };
    const provBlocks = teachNodeId ? await getProvenanceBlocksForNode(teachNodeId) : [];
    const refSummary =
      provBlocks.length > 0
        ? provBlocks
            .slice(0, 3)
            .map((b) => b.cleaned_text || b.assembled_markdown)
            .join("\n\n")
        : grounded.map((c) => c.content_markdown).join("\n\n");
    return buildTeachToMasterSystemPrompt({
      examName: profile?.name || subject.title,
      node,
      referenceSummary: refSummary,
    });
  }
  return aiProvider.buildLiveSessionSystemPrompt({
    sessionType: session.session_type,
    simulationRole: session.simulation_role,
    subjectTitle: subject.title,
    subjectObjective: subject.objective,
    domain: subject.domain_category,
    languageMode: session.language_mode,
    difficulty: session.difficulty,
    bloomLevels: session.bloom_levels,
    chunks: grounded,
    plannedDurationSec: session.planned_duration_sec,
  });
}

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { id: sessionId } = await context.params;
    return await withUserScope(req, async ({ scope }) => {
      await assertLiveSessionOwnership(sessionId, scope);
      const data = await getLiveSessionWithTurns(sessionId);
    if (!data) {
      return NextResponse.json(
        { error: "Live session not found." },
        { status: 404 }
      );
    }

    const contentType = req.headers.get("content-type") || "";

    // Push-to-Talk Audio Multipart FormData
    if (contentType.includes("multipart/form-data")) {
      const formData = await req.formData();
      const audioFile = formData.get("audio");
      const timestampSec = Number(formData.get("timestamp_sec") || 0);
      const wantTts = String(formData.get("tts") || "true") === "true";

      if (!(audioFile instanceof File)) {
        return NextResponse.json(
          { error: "Audio clip is required." },
          { status: 400 }
        );
      }

      const { mimeType: audioMimeType } = validateAudioUpload(audioFile);
      const buffer = Buffer.from(await audioFile.arrayBuffer());
      if (buffer.byteLength <= 0 || buffer.byteLength > MAX_AUDIO_UPLOAD_BYTES) {
        return NextResponse.json(
          { error: "Audio clip size is out of bounds." },
          { status: buffer.byteLength <= 0 ? 400 : 413 }
        );
      }

      const subject = await getSubject(data.session.subject_id, scope);
      if (!subject) {
        return NextResponse.json(
          { error: "Subject not found." },
          { status: 404 }
        );
      }

      const systemPrompt = await buildActiveSessionPrompt(subject, data.session);
      if (!systemPrompt) {
        return NextResponse.json(
          {
            error:
              "All chunks in this session's syllabus are disabled in Study Material Manager. Enable at least one material to continue.",
          },
          { status: 400 }
        );
      }

      const reply = await aiProvider.answerLiveVoiceTurn({
        systemPrompt,
        history: data.turns,
        audioBase64: buffer.toString("base64"),
        audioMimeType,
        generateTtsReply: wantTts,
      });

      const userTurn = await appendLiveTurn({
        session_id: sessionId,
        speaker: "user",
        transcript_text: reply.user_transcript,
        timestamp_sec: timestampSec,
      });
      const aiTurn = await appendLiveTurn({
        session_id: sessionId,
        speaker: "ai",
        transcript_text: reply.ai_reply_markdown,
        timestamp_sec: timestampSec,
      });

      return NextResponse.json(
        {
          userTurn,
          aiTurn,
          audioUrl: reply.audioFileName
            ? `/api/audio/${encodeURIComponent(reply.audioFileName)}`
            : null,
        },
        { status: 201 }
      );
    }

    // JSON: either direct Live API transcript logging OR Push-to-Talk text turn
    const body = (await req.json()) as {
      mode?: "log" | "ptt";
      speaker?: "user" | "ai";
      transcript_text?: string;
      user_text?: string;
      timestamp_sec?: number;
      tts?: boolean;
    };

    if (body.mode === "ptt") {
      const userText = (body.user_text || body.transcript_text || "").trim();
      if (!userText) {
        return NextResponse.json(
          { error: "Message text is required." },
          { status: 400 }
        );
      }

      const subject = await getSubject(data.session.subject_id, scope);
      if (!subject) {
        return NextResponse.json(
          { error: "Subject not found." },
          { status: 404 }
        );
      }

      const systemPrompt = await buildActiveSessionPrompt(subject, data.session);
      if (!systemPrompt) {
        return NextResponse.json(
          {
            error:
              "All chunks in this session's syllabus are disabled in Study Material Manager. Enable at least one material to continue.",
          },
          { status: 400 }
        );
      }

      const reply = await aiProvider.answerLiveVoiceTurn({
        systemPrompt,
        history: data.turns,
        userText,
        generateTtsReply: body.tts !== false,
      });

      const ts = Number(body.timestamp_sec || 0);
      const userTurn = await appendLiveTurn({
        session_id: sessionId,
        speaker: "user",
        transcript_text: reply.user_transcript,
        timestamp_sec: ts,
      });
      const aiTurn = await appendLiveTurn({
        session_id: sessionId,
        speaker: "ai",
        transcript_text: reply.ai_reply_markdown,
        timestamp_sec: ts,
      });

      return NextResponse.json(
        {
          userTurn,
          aiTurn,
          audioUrl: reply.audioFileName
            ? `/api/audio/${encodeURIComponent(reply.audioFileName)}`
            : null,
        },
        { status: 201 }
      );
    }

    // Default: log a transcript turn (works without calling Gemini API)
    const transcript = (body.transcript_text || "").trim();
    if (!transcript) {
      return NextResponse.json(
        { error: "transcript_text is required." },
        { status: 400 }
      );
    }
    const speaker = body.speaker === "ai" ? "ai" : "user";
    const turn = await appendLiveTurn({
      session_id: sessionId,
      speaker,
      transcript_text: transcript,
      timestamp_sec: Number(body.timestamp_sec || 0),
    });
    return NextResponse.json({ turn }, { status: 201 });
    });
  } catch (err) {
    if (err instanceof UploadValidationError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    return errorResponse(err, 400);
  }
}
