import assert from "node:assert/strict";
import fs from "node:fs";
import { registerHooks } from "node:module";
import path from "node:path";
import test, { after } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import ts from "typescript";

const ROOT_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../.."
);

// Register an in-process TypeScript transpiler + extensionless/@/ resolver
// so `node --test lib/__tests__/tutor-engine.test.mjs` runs .ts modules directly.
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith("@/")) {
      const target = path.join(ROOT_DIR, specifier.slice(2));
      for (const candidate of [
        target,
        `${target}.ts`,
        `${target}.tsx`,
        path.join(target, "index.ts"),
      ]) {
        if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
          return {
            url: pathToFileURL(candidate).href,
            shortCircuit: true,
          };
        }
      }
    }

    if (
      (specifier.startsWith("./") || specifier.startsWith("../")) &&
      context.parentURL?.startsWith("file:")
    ) {
      const parentDir = path.dirname(fileURLToPath(context.parentURL));
      const base = path.resolve(parentDir, specifier);
      for (const candidate of [
        base,
        `${base}.ts`,
        `${base}.tsx`,
        path.join(base, "index.ts"),
      ]) {
        if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
          return {
            url: pathToFileURL(candidate).href,
            shortCircuit: true,
          };
        }
      }
    }

    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url.startsWith("file:") && (url.endsWith(".ts") || url.endsWith(".tsx"))) {
      const filePath = fileURLToPath(url);
      const source = fs.readFileSync(filePath, "utf8");
      const transpiled = ts.transpileModule(source, {
        fileName: filePath,
        compilerOptions: {
          module: ts.ModuleKind.ESNext,
          target: ts.ScriptTarget.ES2022,
          esModuleInterop: true,
          isolatedModules: true,
        },
      });
      return {
        format: "module",
        source: transpiled.outputText,
        shortCircuit: true,
      };
    }
    return nextLoad(url, context);
  },
});

const {
  LOCAL_GUEST_USER_ID,
  createSourceWithChunks,
  createSubject,
  deleteSubject,
  getDb,
  newId,
  nowIso,
} = await import("../db.ts");

const {
  AIProviderError,
  TutorNotFoundError,
  TutorValidationError,
  createTutorSession,
  deleteTutorSession,
  getTutorSession,
  listTutorSessions,
  parseSocraticTurnResponse,
  parseVisualSolverResponse,
  recordDiagnosedMistakeKnowledgeGap,
  saveWhiteboardToStudio,
} = await import("../ai/tutor-engine.ts");

const createdSubjectIds = [];
const createdUserIds = [];

async function createTestSubject(userId = null, label = "Tutor Test Subject") {
  const subject = await createSubject({
    title: `${label} ${newId().slice(0, 8)}`,
    objective: "Master problem solving and step diagnosis",
    domain_category: "infra",
    user_id: userId,
  });
  createdSubjectIds.push(subject.id);

  const { chunks } = await createSourceWithChunks({
    subject_id: subject.id,
    title: "Test Source",
    source_type: "manual",
    original_ref: "test://tutor-engine",
    raw_text: "Sample theorem and algebraic steps.",
    chunks: [
      {
        chapter_title: "Chapter 1",
        topic_title: "Chain Rule & Linear Systems",
        content_markdown: "Practice differentiating composite functions carefully.",
      },
    ],
  });

  return { subject, chunk: chunks[0] };
}

function createTestUser() {
  const id = newId();
  const ts = nowIso();
  getDb()
    .prepare(
      `INSERT INTO users (id, email, display_name, avatar_url, password_hash, google_sub, role, created_at, updated_at)
       VALUES (?, ?, ?, NULL, NULL, NULL, 'learner', ?, ?)`
    )
    .run(id, `tutor-test-${id.slice(0, 8)}@example.com`, "Tutor Tester", ts, ts);
  createdUserIds.push(id);
  return id;
}

after(async () => {
  for (const subjectId of createdSubjectIds) {
    try {
      await deleteSubject(subjectId);
    } catch {
      // Best-effort cleanup
    }
  }
  const db = getDb();
  for (const userId of createdUserIds) {
    try {
      db.prepare("DELETE FROM users WHERE id = ?").run(userId);
    } catch {
      // Best-effort cleanup
    }
  }
});

test("parseSocraticTurnResponse parses structured JSON, clamps hint_level, appends follow_up_check, and falls back for plain text", () => {
  const structured = parseSocraticTurnResponse(
    JSON.stringify({
      reply_markdown: "Check the sign when you moved `-4` across the equals sign.",
      hint_level: 9,
      is_correct_attempt: false,
      diagnosed_mistake: {
        concept_label: "Linear Equation Transposition",
        misconception: "Subtracted 4 instead of adding 4 when isolating 2x.",
        step_reference: "Step 1: 2x - 4 = 10",
        severity: "moderate",
      },
      follow_up_check: "What do you get on the right side after adding 4 to both sides?",
    })
  );

  assert.equal(structured.hint_level, 4);
  assert.equal(structured.is_correct_attempt, false);
  assert.match(structured.reply_markdown, /\*\*Check Yourself:\*\* What do you get/);
  assert.deepEqual(structured.diagnosed_mistake, {
    concept_label: "Linear Equation Transposition",
    misconception: "Subtracted 4 instead of adding 4 when isolating 2x.",
    step_reference: "Step 1: 2x - 4 = 10",
    severity: "moderate",
  });

  const plainFallback = parseSocraticTurnResponse(
    "Think about which operation undoes subtraction first."
  );
  assert.equal(
    plainFallback.reply_markdown,
    "Think about which operation undoes subtraction first."
  );
  assert.equal(plainFallback.hint_level, 1);
  assert.equal(plainFallback.is_correct_attempt, null);
  assert.equal(plainFallback.diagnosed_mistake, null);
});

test("parseVisualSolverResponse parses fenced whiteboard steps and rejects invalid or empty responses", () => {
  const parsed = parseVisualSolverResponse(`\`\`\`json
{
  "title": "Derivative of sin(3x^2)",
  "steps": [
    {
      "step_number": 1,
      "title": "Identify outer and inner functions",
      "expression_or_diagram": "f(g(x)) = sin(u), u = 3x^2",
      "explanation": "Apply the chain rule to nested functions."
    },
    {
      "step_number": 2,
      "title": "Multiply outer derivative by inner derivative",
      "expression_or_diagram": "cos(3x^2) * 6x",
      "explanation": "Differentiate sin(u) -> cos(u) and 3x^2 -> 6x."
    }
  ],
  "final_answer_markdown": "$6x\\\\cos(3x^2)$"
}
\`\`\``);

  assert.equal(parsed.title, "Derivative of sin(3x^2)");
  assert.equal(parsed.steps.length, 2);
  assert.equal(parsed.steps[0].step_number, 1);
  assert.equal(parsed.steps[1].expression_or_diagram, "cos(3x^2) * 6x");
  assert.match(parsed.final_answer_markdown, /6x/);

  assert.throws(
    () => parseVisualSolverResponse("not valid json at all"),
    AIProviderError
  );
  assert.throws(
    () =>
      parseVisualSolverResponse(
        JSON.stringify({ title: "Empty", steps: [], final_answer_markdown: "x" })
      ),
    AIProviderError
  );
});

test("createTutorSession, listTutorSessions, and deleteTutorSession respect subject and user isolation", async () => {
  const { subject, chunk } = await createTestSubject(null, "Local Tutor Subject");
  const scopedUserId = createTestUser();
  const { subject: userSubject } = await createTestSubject(
    scopedUserId,
    "Scoped User Subject"
  );

  const s1 = await createTutorSession({
    subjectId: subject.id,
    userId: LOCAL_GUEST_USER_ID,
    chunkId: chunk.id,
    mode: "socratic_tutor",
    title: "Session One",
  });
  const s2 = await createTutorSession({
    subjectId: subject.id,
    userId: LOCAL_GUEST_USER_ID,
    mode: "visual_solver",
  });

  const listed = await listTutorSessions(subject.id, LOCAL_GUEST_USER_ID);
  assert.equal(listed.length, 2);
  assert.ok(listed.some((s) => s.id === s1.id && s.chunk_id === chunk.id));
  assert.ok(listed.some((s) => s.id === s2.id && s.mode === "visual_solver"));

  // Cross-user isolation check
  assert.equal(await getTutorSession(s1.id, scopedUserId), null);
  assert.equal(await deleteTutorSession(s1.id, scopedUserId), false);
  assert.equal((await listTutorSessions(subject.id, scopedUserId)).length, 0);

  // Scoped user session creation & deletion
  const userSession = await createTutorSession({
    subjectId: userSubject.id,
    userId: scopedUserId,
    mode: "socratic_tutor",
  });
  assert.equal((await listTutorSessions(userSubject.id, scopedUserId)).length, 1);
  assert.equal(await deleteTutorSession(userSession.id, scopedUserId), true);
  assert.equal((await listTutorSessions(userSubject.id, scopedUserId)).length, 0);

  // Validation and NotFound guards
  await assert.rejects(
    () =>
      createTutorSession({
        subjectId: subject.id,
        userId: LOCAL_GUEST_USER_ID,
        mode: "invalid_mode",
      }),
    TutorValidationError
  );
  await assert.rejects(
    () =>
      createTutorSession({
        subjectId: "non-existent-subject-id",
        userId: LOCAL_GUEST_USER_ID,
      }),
    TutorNotFoundError
  );

  assert.equal(await deleteTutorSession(s1.id, LOCAL_GUEST_USER_ID), true);
  assert.equal(await deleteTutorSession(s2.id, LOCAL_GUEST_USER_ID), true);
  assert.equal((await listTutorSessions(subject.id, LOCAL_GUEST_USER_ID)).length, 0);
});

test("recordDiagnosedMistakeKnowledgeGap creates and increments tutor_mistake_count in knowledge_gaps", async () => {
  const { subject, chunk } = await createTestSubject(null, "Knowledge Gap Tutor");

  const firstGap = await recordDiagnosedMistakeKnowledgeGap({
    userId: LOCAL_GUEST_USER_ID,
    subjectId: subject.id,
    chunkId: chunk.id,
    mistake: {
      concept_label: "Chain Rule Inner Derivative",
      misconception: "Forgot to multiply by d/dx(3x^2).",
      step_reference: "Step 2",
      severity: "moderate",
      recorded_at: nowIso(),
    },
  });

  assert.equal(firstGap.concept_label, "Chain Rule Inner Derivative");
  assert.equal(firstGap.gap_score, 65);
  assert.equal(firstGap.status, "open");
  assert.equal(firstGap.signals?.tutor_mistake_count, 1);
  assert.equal(firstGap.signals?.reasons.length, 1);

  const secondGap = await recordDiagnosedMistakeKnowledgeGap({
    userId: LOCAL_GUEST_USER_ID,
    subjectId: subject.id,
    chunkId: chunk.id,
    mistake: {
      concept_label: "chain rule inner derivative",
      misconception: "Omitted inner derivative factor again on composite sine.",
      step_reference: "Step 3",
      severity: "critical",
      recorded_at: nowIso(),
    },
  });

  assert.equal(secondGap.id, firstGap.id);
  assert.equal(secondGap.gap_score, 90);
  assert.equal(secondGap.signals?.tutor_mistake_count, 2);
  assert.equal(secondGap.signals?.reasons.length, 2);
});

test("saveWhiteboardToStudio validates non-empty steps and inserts whiteboard artifact into studio_artifacts", async () => {
  const { subject, chunk } = await createTestSubject(null, "Whiteboard Studio Test");
  const session = await createTutorSession({
    subjectId: subject.id,
    userId: LOCAL_GUEST_USER_ID,
    chunkId: chunk.id,
    mode: "visual_solver",
    title: "Gaussian Elimination Board",
  });

  await assert.rejects(
    () =>
      saveWhiteboardToStudio({
        sessionId: session.id,
        userId: LOCAL_GUEST_USER_ID,
      }),
    TutorValidationError
  );

  const steps = [
    {
      step_number: 1,
      title: "Write augmented matrix",
      expression_or_diagram: "[ 2  1 | 5 ]\n[ 1 -1 | 1 ]",
      explanation: "Represent system coefficients cleanly.",
    },
    {
      step_number: 2,
      title: "Eliminate lower-left entry",
      expression_or_diagram: "R2 <- 2*R2 - R1 => [ 0 -3 | -3 ]",
      explanation: "Solve back-substitution y = 1, x = 2.",
    },
  ];

  getDb()
    .prepare("UPDATE tutor_sessions SET whiteboard_steps_json = ? WHERE id = ?")
    .run(JSON.stringify(steps), session.id);

  const { artifact } = await saveWhiteboardToStudio({
    sessionId: session.id,
    userId: LOCAL_GUEST_USER_ID,
    title: "Linear System Whiteboard",
  });

  assert.equal(artifact.artifact_type, "whiteboard");
  assert.equal(artifact.subject_id, subject.id);
  assert.equal(artifact.chunk_id, chunk.id);
  assert.equal(artifact.title, "Linear System Whiteboard");

  const payload = JSON.parse(artifact.payload_json);
  assert.equal(payload.sessionId, session.id);
  assert.equal(payload.steps.length, 2);
  assert.equal(payload.blocks.length, 2);
  assert.equal(payload.blocks[0].formulaOrDiagram, steps[0].expression_or_diagram);

  const row = getDb()
    .prepare("SELECT * FROM studio_artifacts WHERE id = ?")
    .get(artifact.id);
  assert.ok(row);
  assert.equal(row.artifact_type, "whiteboard");
});
