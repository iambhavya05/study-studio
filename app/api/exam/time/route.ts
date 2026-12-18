import { NextRequest, NextResponse, connection } from "next/server";
import { errorResponse } from "@/lib/api-helpers";
import { withUserScope } from "@/lib/auth/guards";
import { newId, nowIso } from "@/lib/db";
import { getDbClient } from "@/lib/db/client";
import { resolveExamProfile } from "@/lib/exam/planner";
import type { TimeActivityType, TimeEvent } from "@/lib/exam/types";

const VALID_ACTIVITIES = new Set<TimeActivityType>([
  "read",
  "test",
  "revise",
  "ai_assist",
  "voice",
]);

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

function emptyActivityRecord(): Record<TimeActivityType, number> {
  return {
    read: 0,
    test: 0,
    revise: 0,
    ai_assist: 0,
    voice: 0,
  };
}

export async function GET(req: NextRequest) {
  try {
    await connection();
    return await withUserScope(req, async () => {

      const requestedProfileId =
        req.nextUrl.searchParams.get("examProfileId")?.trim() || null;
      const resolvedProfile = requestedProfileId
        ? { id: requestedProfileId }
        : await resolveExamProfile();
      const filterProfileId = resolvedProfile?.id ?? null;

      const db = await getDbClient();
      const now = new Date();
      const todayUtcStart = new Date(
        Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())
      ).toISOString();

      const allEvents = filterProfileId
        ? await db.query<TimeEvent>(
            `SELECT id, session_id, exam_profile_id, node_id, activity_type, active_seconds, started_at, ended_at
             FROM time_events
             WHERE exam_profile_id = ?
             ORDER BY started_at DESC`,
            [filterProfileId]
          )
        : await db.query<TimeEvent>(
            `SELECT id, session_id, exam_profile_id, node_id, activity_type, active_seconds, started_at, ended_at
             FROM time_events
             ORDER BY started_at DESC`
          );

      let todayActiveSeconds = 0;
      let totalActiveSeconds = 0;
      const byNodeSeconds: Record<string, number> = {};
      const byActivitySeconds = emptyActivityRecord();

      for (const evt of allEvents) {
        const sec = Math.max(0, Number(evt.active_seconds ?? 0));
        totalActiveSeconds += sec;
        if (evt.started_at >= todayUtcStart) {
          todayActiveSeconds += sec;
        }
        if (evt.node_id) {
          byNodeSeconds[evt.node_id] = (byNodeSeconds[evt.node_id] ?? 0) + sec;
        }
        if (VALID_ACTIVITIES.has(evt.activity_type)) {
          byActivitySeconds[evt.activity_type] += sec;
        }
      }

      const byNodeMinutes: Record<string, number> = {};
      const byNode: Record<
        string,
        { active_seconds: number; active_minutes: number }
      > = {};
      for (const [nid, sec] of Object.entries(byNodeSeconds)) {
        const mins = round1(sec / 60);
        byNodeMinutes[nid] = mins;
        byNode[nid] = { active_seconds: sec, active_minutes: mins };
      }

      const byActivityMinutes = emptyActivityRecord();
      const byActivity = {} as Record<
        TimeActivityType,
        { active_seconds: number; active_minutes: number }
      >;
      for (const act of VALID_ACTIVITIES) {
        const sec = byActivitySeconds[act];
        const mins = round1(sec / 60);
        byActivityMinutes[act] = mins;
        byActivity[act] = { active_seconds: sec, active_minutes: mins };
      }

      return NextResponse.json({
        exam_profile_id: filterProfileId,
        events: allEvents.slice(0, 100),
        today_active_seconds: todayActiveSeconds,
        today_active_minutes: round1(todayActiveSeconds / 60),
        total_active_seconds: totalActiveSeconds,
        total_active_minutes: round1(totalActiveSeconds / 60),
        by_node: byNode,
        by_node_seconds: byNodeSeconds,
        by_node_minutes: byNodeMinutes,
        by_activity: byActivity,
        by_activity_seconds: byActivitySeconds,
        by_activity_minutes: byActivityMinutes,
      });
    });
  } catch (err) {
    return errorResponse(err, 500);
  }
}

export async function POST(req: NextRequest) {
  try {
    return await withUserScope(req, async () => {
      const rawText = await req.text();
      let parsed: Record<string, unknown>;
      try {
        const candidate = rawText.trim() ? JSON.parse(rawText) : {};
        if (!candidate || typeof candidate !== "object" || Array.isArray(candidate)) {
          return NextResponse.json(
            { error: "Request body must be a JSON object." },
            { status: 400 }
          );
        }
        parsed = candidate as Record<string, unknown>;
      } catch {
        return NextResponse.json(
          { error: "Invalid JSON payload." },
          { status: 400 }
        );
      }

      const rawSeconds = parsed.activeSeconds ?? parsed.active_seconds;
      const activeSeconds = Math.round(Number(rawSeconds));
      if (!Number.isFinite(activeSeconds) || activeSeconds <= 0) {
        return NextResponse.json(
          { error: "activeSeconds must be a positive number greater than 0." },
          { status: 400 }
        );
      }
      const clampedSeconds = Math.min(activeSeconds, 86_400);

      const rawActivity =
        parsed.activityType ?? parsed.activity_type ?? "read";
      if (
        typeof rawActivity !== "string" ||
        !VALID_ACTIVITIES.has(rawActivity as TimeActivityType)
      ) {
        return NextResponse.json(
          {
            error:
              "activityType must be one of: read, test, revise, ai_assist, voice.",
          },
          { status: 400 }
        );
      }
      const activityType = rawActivity as TimeActivityType;

      const rawSessionId = parsed.sessionId ?? parsed.session_id;
      const sessionId =
        typeof rawSessionId === "string" && rawSessionId.trim()
          ? rawSessionId.trim().slice(0, 128)
          : newId();

      const rawProfileId = parsed.examProfileId ?? parsed.exam_profile_id;
      let examProfileId =
        typeof rawProfileId === "string" && rawProfileId.trim()
          ? rawProfileId.trim()
          : null;

      const rawNodeId = parsed.nodeId ?? parsed.node_id;
      let nodeId =
        typeof rawNodeId === "string" && rawNodeId.trim()
          ? rawNodeId.trim()
          : null;

      const db = await getDbClient();

      if (nodeId) {
        const nodeRow = await db.queryOne<{
          id: string;
          exam_profile_id: string;
        }>(
          "SELECT id, exam_profile_id FROM learning_nodes WHERE id = ? LIMIT 1",
          [nodeId]
        );
        if (!nodeRow) {
          nodeId = null;
        } else if (!examProfileId) {
          examProfileId = nodeRow.exam_profile_id;
        }
      }

      if (examProfileId) {
        const profileRow = await db.queryOne<{ id: string }>(
          "SELECT id FROM exam_profiles WHERE id = ? LIMIT 1",
          [examProfileId]
        );
        if (!profileRow) {
          examProfileId = null;
        }
      }

      const rawEndedAt = parsed.endedAt ?? parsed.ended_at;
      const rawStartedAt = parsed.startedAt ?? parsed.started_at;

      const endedMs =
        typeof rawEndedAt === "string" && Number.isFinite(Date.parse(rawEndedAt))
          ? Date.parse(rawEndedAt)
          : Date.now();
      const endedAt = new Date(endedMs).toISOString();

      const startedMs =
        typeof rawStartedAt === "string" &&
        Number.isFinite(Date.parse(rawStartedAt))
          ? Date.parse(rawStartedAt)
          : endedMs - clampedSeconds * 1000;
      const startedAt = new Date(
        Math.min(startedMs, endedMs)
      ).toISOString();

      const event: TimeEvent = {
        id: newId(),
        session_id: sessionId,
        exam_profile_id: examProfileId,
        node_id: nodeId,
        activity_type: activityType,
        active_seconds: clampedSeconds,
        started_at: startedAt,
        ended_at: endedAt || nowIso(),
      };

      await db.execute(
        `INSERT INTO time_events (
           id, session_id, exam_profile_id, node_id, activity_type,
           active_seconds, started_at, ended_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          event.id,
          event.session_id,
          event.exam_profile_id,
          event.node_id,
          event.activity_type,
          event.active_seconds,
          event.started_at,
          event.ended_at,
        ]
      );

      return NextResponse.json({ ok: true, event }, { status: 201 });
    });
  } catch (err) {
    return errorResponse(err, 400);
  }
}
