import { NextRequest, NextResponse } from "next/server";
import { connection } from "next/server";
import {
  deleteSetting,
  getProviderKeySettingName,
  getPublicSettings,
  setSetting,
} from "@/lib/db";
import { isValidAIProvider } from "@/lib/ai/models";
import { isValidLanguageMode } from "@/lib/domains";
import { errorResponse } from "@/lib/api-helpers";

export async function GET() {
  await connection();
  return NextResponse.json(getPublicSettings());
}

export async function PUT(req: NextRequest) {
  try {
    const body = (await req.json()) as {
      aiProvider?: string;
      apiKey?: string;
      clearApiKey?: boolean;
      clearProviderKey?: string;
      aiModel?: string;
      localBaseUrl?: string;
      defaultLanguage?: string;
      googleOauthClientId?: string;
      driveConnectedEmail?: string;
      clearDriveConnection?: boolean;
    };

    const targetProvider = isValidAIProvider(body.aiProvider)
      ? body.aiProvider
      : undefined;

    if (body.aiProvider !== undefined) {
      if (!targetProvider) {
        return NextResponse.json(
          { error: "Invalid AI provider." },
          { status: 400 }
        );
      }
      setSetting("ai_provider", targetProvider);
    }

    const activeProv = targetProvider || getPublicSettings().aiProvider;

    if (body.clearProviderKey && isValidAIProvider(body.clearProviderKey)) {
      deleteSetting(getProviderKeySettingName(body.clearProviderKey));
    } else if (body.clearApiKey) {
      deleteSetting(getProviderKeySettingName(activeProv));
    } else if (
      typeof body.apiKey === "string" &&
      body.apiKey.trim().length > 0
    ) {
      setSetting(getProviderKeySettingName(activeProv), body.apiKey.trim());
    }

    if (typeof body.localBaseUrl === "string") {
      setSetting("local_base_url", body.localBaseUrl.trim());
    }

    if (typeof body.aiModel === "string" && body.aiModel.trim().length > 0) {
      setSetting("ai_model", body.aiModel.trim());
    }

    if (body.defaultLanguage !== undefined) {
      if (!isValidLanguageMode(body.defaultLanguage)) {
        return NextResponse.json(
          { error: "Invalid default language mode." },
          { status: 400 }
        );
      }
      setSetting("default_language", body.defaultLanguage);
    }

    if (typeof body.googleOauthClientId === "string") {
      setSetting("google_oauth_client_id", body.googleOauthClientId.trim());
    }

    if (body.clearDriveConnection) {
      deleteSetting("drive_connected_email");
    } else if (typeof body.driveConnectedEmail === "string") {
      setSetting("drive_connected_email", body.driveConnectedEmail.trim());
    }

    return NextResponse.json(getPublicSettings());
  } catch (err) {
    return errorResponse(err, 400);
  }
}
