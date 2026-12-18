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
import { isValidColorSchemePreference } from "@/lib/ui/color-scheme";
import { errorResponse } from "@/lib/api-helpers";
import { withUserScope } from "@/lib/auth/guards";

export async function GET(req: NextRequest) {
  try {
    await connection();
    return await withUserScope(req, async ({ scope }) =>
      NextResponse.json(await getPublicSettings(scope))
    );
  } catch (err) {
    return errorResponse(err, 401);
  }
}

export async function PUT(req: NextRequest) {
  try {
    return await withUserScope(req, async ({ scope }) => {
    const body = (await req.json()) as {
      aiProvider?: string;
      apiKey?: string;
      clearApiKey?: boolean;
      clearProviderKey?: string;
      aiModel?: string;
      localBaseUrl?: string;
      defaultLanguage?: string;
      colorScheme?: string;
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
      await setSetting("ai_provider", targetProvider, scope);
    }

    const activeProv = targetProvider || (await getPublicSettings(scope)).aiProvider;

    if (body.clearProviderKey && isValidAIProvider(body.clearProviderKey)) {
      await deleteSetting(getProviderKeySettingName(body.clearProviderKey), scope);
    } else if (body.clearApiKey) {
      await deleteSetting(getProviderKeySettingName(activeProv), scope);
    } else if (
      typeof body.apiKey === "string" &&
      body.apiKey.trim().length > 0
    ) {
      await setSetting(
        getProviderKeySettingName(activeProv),
        body.apiKey.trim(),
        scope
      );
    }

    if (typeof body.localBaseUrl === "string") {
      await setSetting("local_base_url", body.localBaseUrl.trim(), scope);
    }

    if (typeof body.aiModel === "string" && body.aiModel.trim().length > 0) {
      await setSetting("ai_model", body.aiModel.trim(), scope);
    }

    if (body.defaultLanguage !== undefined) {
      if (!isValidLanguageMode(body.defaultLanguage)) {
        return NextResponse.json(
          { error: "Invalid default language mode." },
          { status: 400 }
        );
      }
      await setSetting("default_language", body.defaultLanguage, scope);
    }

    if (body.colorScheme !== undefined) {
      if (!isValidColorSchemePreference(body.colorScheme)) {
        return NextResponse.json(
          { error: "Invalid colorScheme. Expected 'system', 'light', or 'dark'." },
          { status: 400 }
        );
      }
      await setSetting("color_scheme", body.colorScheme, scope);
    }

    return NextResponse.json(await getPublicSettings(scope));
    });
  } catch (err) {
    return errorResponse(err, 400);
  }
}
