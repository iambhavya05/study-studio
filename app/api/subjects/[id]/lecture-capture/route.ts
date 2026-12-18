import { NextRequest, NextResponse } from "next/server";
import { errorResponse } from "@/lib/api-helpers";
import {
  AIProviderError,
  captureLiveLecture,
  MissingApiKeyError,
  TutorNotFoundError,
  TutorValidationError,
} from "@/lib/ai/tutor-engine";
import {
  getDbUserScope,
  requireUser,
  UnauthorizedError,
} from "@/lib/auth/session";
import { getSubject } from "@/lib/db";
import {
  UploadValidationError,
  validateAudioUpload,
} from "@/lib/ingestion/extractors";

const MAX_LECTURE_AUDIO_BYTES = 25 * 1024 * 1024;

function mapLectureCaptureError(err: unknown) {
  if (err instanceof UnauthorizedError) {
    return NextResponse.json(
      { error: err.message, code: err.code },
      { status: 401 }
    );
  }
  if (err instanceof UploadValidationError) {
    return NextResponse.json(
      { error: err.message, code: "UPLOAD_VALIDATION_ERROR" },
      { status: err.status }
    );
  }
  if (err instanceof TutorValidationError) {
    return NextResponse.json(
      { error: err.message, code: "VALIDATION_ERROR" },
      { status: 400 }
    );
  }
  if (err instanceof TutorNotFoundError) {
    return NextResponse.json(
      { error: err.message, code: "NOT_FOUND" },
      { status: 404 }
    );
  }
  if (err instanceof MissingApiKeyError) {
    return NextResponse.json(
      { error: err.message, code: err.code },
      { status: 400 }
    );
  }
  if (err instanceof AIProviderError) {
    return NextResponse.json(
      { error: err.message, code: "AI_PROVIDER_ERROR" },
      { status: 502 }
    );
  }
  return errorResponse(err, 500);
}

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const user = await requireUser(req);
    const { id: subjectId } = await context.params;
    const subject = await getSubject(subjectId, getDbUserScope(user.id));
    if (!subject) {
      return NextResponse.json(
        { error: "Subject not found.", code: "NOT_FOUND" },
        { status: 404 }
      );
    }

    let formData: FormData;
    try {
      formData = await req.formData();
    } catch {
      return NextResponse.json(
        {
          error: "Request body must be multipart/form-data.",
          code: "VALIDATION_ERROR",
        },
        { status: 400 }
      );
    }

    const audioEntry = formData.get("audio") ?? formData.get("file");
    if (!(audioEntry instanceof File)) {
      return NextResponse.json(
        {
          error: "An audio file field ('audio') is required.",
          code: "VALIDATION_ERROR",
        },
        { status: 400 }
      );
    }

    const { mimeType } = validateAudioUpload(audioEntry);
    const audioBuffer = Buffer.from(await audioEntry.arrayBuffer());
    if (audioBuffer.length === 0) {
      return NextResponse.json(
        {
          error: "Uploaded audio recording is empty.",
          code: "VALIDATION_ERROR",
        },
        { status: 400 }
      );
    }
    if (audioBuffer.length > MAX_LECTURE_AUDIO_BYTES) {
      return NextResponse.json(
        {
          error: "Audio clip exceeds the 25 MB upload limit.",
          code: "UPLOAD_VALIDATION_ERROR",
        },
        { status: 413 }
      );
    }

    const rawTitle = formData.get("title");
    const title =
      typeof rawTitle === "string" && rawTitle.trim()
        ? rawTitle.trim()
        : undefined;

    const rawLang = formData.get("languageMode");
    const languageMode =
      typeof rawLang === "string" && rawLang.trim()
        ? rawLang.trim()
        : undefined;

    const result = await captureLiveLecture({
      userId: user.id,
      subjectId,
      audioBuffer,
      mimeType,
      fileName: audioEntry.name || "lecture.webm",
      title,
      languageMode,
    });

    return NextResponse.json(result, { status: 201 });
  } catch (err) {
    return mapLectureCaptureError(err);
  }
}
