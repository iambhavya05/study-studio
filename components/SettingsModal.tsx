"use client";

import { useState } from "react";
import {
  CheckCircle2,
  Cpu,
  HardDrive,
  KeyRound,
  Loader2,
  Server,
  ShieldAlert,
  Sparkles,
  Trash2,
} from "lucide-react";
import { ModalDialog } from "./ModalDialog";
import {
  AI_PROVIDERS,
  findCatalogModel,
  getModelsForProvider,
  LOCAL_ENDPOINT_PRESETS,
  normalizeDeprecatedGeminiModel,
  type AIProviderId,
} from "@/lib/ai/models";
import { LANGUAGE_MODES } from "@/lib/domains";
import {
  clearDriveTokenCache,
  fetchDriveUserEmail,
  getEffectiveGoogleClientId,
  hasValidCachedDriveToken,
  requestDriveAccessToken,
} from "@/lib/google-drive";
import type { AppSettings, LanguageMode } from "@/lib/types";

interface SettingsModalProps {
  open: boolean;
  onClose: () => void;
  settings: AppSettings;
  onSaved: (next: AppSettings) => void;
}

function SettingsForm({
  onClose,
  settings,
  onSaved,
}: Omit<SettingsModalProps, "open">) {
  const [aiProvider, setAiProvider] = useState<AIProviderId>(
    settings.aiProvider || "gemini"
  );
  const [apiKeyInput, setApiKeyInput] = useState("");
  const [aiModel, setAiModel] = useState(() =>
    settings.aiProvider === "gemini"
      ? normalizeDeprecatedGeminiModel(settings.aiModel)
      : settings.aiModel || "gemini-4-hydrogen"
  );
  const [customModelInput, setCustomModelInput] = useState(() => {
    const normalized =
      settings.aiProvider === "gemini"
        ? normalizeDeprecatedGeminiModel(settings.aiModel)
        : settings.aiModel;
    const known = findCatalogModel(normalized);
    return known && known.provider === settings.aiProvider
      ? ""
      : normalized || "";
  });
  const [localBaseUrl, setLocalBaseUrl] = useState(
    settings.localBaseUrl || "http://localhost:11434/v1"
  );
  const [defaultLanguage, setDefaultLanguage] = useState<LanguageMode>(
    settings.defaultLanguage || "english"
  );
  const effectiveDriveClientId = getEffectiveGoogleClientId(
    settings.googleOauthClientId
  );
  const [driveConnectedEmail, setDriveConnectedEmail] = useState(
    settings.driveConnectedEmail || ""
  );
  const [hasDriveSessionToken, setHasDriveSessionToken] = useState(() =>
    hasValidCachedDriveToken(effectiveDriveClientId)
  );
  const [connectingDrive, setConnectingDrive] = useState(false);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<{
    ok: boolean;
    message: string;
  } | null>(null);
  const [error, setError] = useState<string | null>(null);

  const providerMeta =
    AI_PROVIDERS.find((p) => p.id === aiProvider) || AI_PROVIDERS[0];
  const providerModels = getModelsForProvider(aiProvider);
  const effectiveModelId = customModelInput.trim() || aiModel;
  const activeCatalogEntry = findCatalogModel(effectiveModelId);
  const activeKeyStatus = settings.providerKeys?.[aiProvider];

  function handleProviderSwitch(nextProv: AIProviderId) {
    setAiProvider(nextProv);
    setApiKeyInput("");
    setCustomModelInput("");
    setTestResult(null);
    setError(null);
    const meta = AI_PROVIDERS.find((p) => p.id === nextProv);
    if (meta) {
      setAiModel(meta.defaultModel);
    }
  }

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    setError(null);
    try {
      const res = await fetch("/api/settings", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          aiProvider,
          ...(apiKeyInput.trim() ? { apiKey: apiKeyInput.trim() } : {}),
          aiModel: effectiveModelId,
          localBaseUrl: localBaseUrl.trim(),
          defaultLanguage,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Failed to save settings.");
      onSaved(data);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to save settings.");
    } finally {
      setSaving(false);
    }
  }

  async function handleTestConnection() {
    setTesting(true);
    setTestResult(null);
    setError(null);
    try {
      const res = await fetch("/api/settings/test", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          aiProvider,
          ...(apiKeyInput.trim() ? { apiKey: apiKeyInput.trim() } : {}),
          aiModel: effectiveModelId,
          localBaseUrl: localBaseUrl.trim(),
        }),
      });
      const data = (await res.json()) as { ok: boolean; message: string };
      setTestResult({ ok: Boolean(data.ok), message: data.message });
    } catch (err) {
      setTestResult({
        ok: false,
        message: err instanceof Error ? err.message : "Connection test failed.",
      });
    } finally {
      setTesting(false);
    }
  }

  async function handleClearKey() {
    setSaving(true);
    setError(null);
    try {
      const res = await fetch("/api/settings", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ clearProviderKey: aiProvider }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Failed to clear key.");
      setApiKeyInput("");
      setTestResult(null);
      onSaved(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to clear key.");
    } finally {
      setSaving(false);
    }
  }

  async function handleConnectDrive() {
    setConnectingDrive(true);
    setError(null);
    try {
      const token = await requestDriveAccessToken(
        effectiveDriveClientId,
        "consent"
      );
      const email = await fetchDriveUserEmail(token);
      const res = await fetch("/api/settings", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          driveConnectedEmail: email || "Connected",
        }),
      });
      const data = (await res.json()) as AppSettings;
      if (res.ok) {
        setDriveConnectedEmail(data.driveConnectedEmail);
        setHasDriveSessionToken(
          hasValidCachedDriveToken(effectiveDriveClientId)
        );
        onSaved(data);
      }
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Google Drive connection failed."
      );
    } finally {
      setConnectingDrive(false);
    }
  }

  async function handleDisconnectDrive() {
    clearDriveTokenCache();
    const res = await fetch("/api/settings", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ clearDriveConnection: true }),
    });
    const data = (await res.json()) as AppSettings;
    if (res.ok) {
      setDriveConnectedEmail("");
      setHasDriveSessionToken(false);
      onSaved(data);
    }
  }

  const canTest =
    aiProvider === "openai_compatible"
      ? Boolean(localBaseUrl.trim())
      : Boolean(apiKeyInput.trim() || activeKeyStatus?.hasKey);

  return (
    <form
      onSubmit={handleSave}
      className="flex min-h-0 flex-1 flex-col overflow-hidden"
    >
      <div className="flex-1 space-y-4 overflow-y-auto px-6 py-4">
      {/* Provider Switcher */}
      <div>
        <span className="mb-1.5 block text-xs font-semibold uppercase tracking-wider text-[#57534e]">
          AI Provider (BYOK / Local)
        </span>
        <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-4">
          {AI_PROVIDERS.map((p) => {
            const selected = aiProvider === p.id;
            const hasSavedKey = settings.providerKeys?.[p.id]?.hasKey;
            return (
              <button
                key={p.id}
                type="button"
                onClick={() => handleProviderSwitch(p.id)}
                className={`flex items-center justify-center gap-1.5 rounded-lg border px-2.5 py-2 text-xs font-medium transition-colors ${
                  selected
                    ? "border-[#9a3412] bg-[#fff7ed] text-[#9a3412]"
                    : "border-[#e5dfd5] bg-white text-[#57534e] hover:bg-[#faf8f5]"
                }`}
              >
                {hasSavedKey && (
                  <span className="h-1.5 w-1.5 rounded-full bg-[#0f766e]" />
                )}
                <span>{p.shortLabel}</span>
              </button>
            );
          })}
        </div>
        <p className="mt-1.5 text-[11px] text-[#57534e]">
          {providerMeta.description}
        </p>
      </div>

      {/* Credential Status Banner */}
      <div className="rounded-lg border border-[#e5dfd5] bg-[#faf8f5] p-3 text-xs text-[#57534e]">
        {aiProvider === "openai_compatible" ? (
          <div className="flex items-center gap-2 text-[#0f766e]">
            <Server className="h-4 w-4 shrink-0" />
            <span>
              Local / OpenAI-compatible mode ready. API key is optional for
              Ollama &amp; LM Studio.
            </span>
          </div>
        ) : activeKeyStatus?.hasKey ? (
          <div className="flex items-center justify-between gap-2">
            <span className="flex items-center gap-2 font-medium text-[#0f766e]">
              <CheckCircle2 className="h-4 w-4" />
              Active {providerMeta.shortLabel} key ({activeKeyStatus.maskedKey})
            </span>
            <button
              type="button"
              onClick={handleClearKey}
              disabled={saving}
              className="inline-flex items-center gap-1 rounded px-2 py-1 text-xs text-rose-700 hover:bg-rose-50"
            >
              <Trash2 className="h-3.5 w-3.5" />
              Remove key
            </button>
          </div>
        ) : (
          <div className="flex items-center gap-2 text-amber-800">
            <ShieldAlert className="h-4 w-4 shrink-0" />
            <span>
              No {providerMeta.shortLabel} API key set. Local reading,
              PDF/DOCX/URL ingestion, notes, anomalies, and FTS5 search still
              work without a key.
            </span>
          </div>
        )}
      </div>

      {/* Local Base URL if openai_compatible */}
      {aiProvider === "openai_compatible" && (
        <div>
          <div className="mb-1 flex flex-wrap items-center justify-between gap-2">
            <label
              htmlFor="local-base-url"
              className="text-xs font-medium text-[#1c1917]"
            >
              OpenAI-Compatible Base URL
            </label>
            <div className="flex gap-1">
              {LOCAL_ENDPOINT_PRESETS.map((preset) => (
                <button
                  key={preset.label}
                  type="button"
                  onClick={() => setLocalBaseUrl(preset.url)}
                  className="rounded border border-[#d6cbbd] bg-[#faf8f5] px-2 py-0.5 text-[10px] font-medium text-[#57534e] hover:bg-[#f3efe9]"
                >
                  {preset.label}
                </button>
              ))}
            </div>
          </div>
          <input
            id="local-base-url"
            type="url"
            value={localBaseUrl}
            onChange={(e) => setLocalBaseUrl(e.target.value)}
            placeholder="http://localhost:11434/v1"
            className="w-full rounded-lg border border-[#d6cbbd] bg-white px-3 py-2 font-mono text-xs text-[#1c1917] focus:border-[#9a3412] focus:outline-none"
          />
        </div>
      )}

      {/* API Key Input */}
      <div>
        <label
          htmlFor="provider-api-key"
          className="mb-1.5 flex items-center gap-1.5 text-sm font-medium text-[#1c1917]"
        >
          <KeyRound className="h-4 w-4 text-[#9a3412]" />
          {providerMeta.label} API Key{" "}
          {!providerMeta.requiresKey && (
            <span className="text-xs font-normal text-[#78716c]">
              (Optional)
            </span>
          )}
        </label>
        <input
          id="provider-api-key"
          type="password"
          autoFocus
          value={apiKeyInput}
          onChange={(e) => setApiKeyInput(e.target.value)}
          placeholder={
            activeKeyStatus?.hasKey
              ? "Enter a new key to replace existing key…"
              : providerMeta.keyPlaceholder
          }
          className="w-full rounded-lg border border-[#d6cbbd] bg-white px-3 py-2 text-sm text-[#1c1917] placeholder:text-[#a8a29e] focus:border-[#9a3412] focus:outline-none"
        />
      </div>

      {/* Model Selector + Language */}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <div>
          <label
            htmlFor="ai-model-select"
            className="mb-1.5 block text-sm font-medium text-[#1c1917]"
          >
            {providerMeta.shortLabel} Model Preset
          </label>
          <select
            id="ai-model-select"
            value={aiModel}
            onChange={(e) => {
              setAiModel(e.target.value);
              setCustomModelInput("");
            }}
            className="w-full rounded-lg border border-[#d6cbbd] bg-white px-3 py-2 text-sm text-[#1c1917] focus:border-[#9a3412] focus:outline-none"
          >
            {providerModels.map((m) => (
              <option key={m.id} value={m.id}>
                {m.label}
              </option>
            ))}
          </select>
        </div>

        <div>
          <label
            htmlFor="default-language"
            className="mb-1.5 block text-sm font-medium text-[#1c1917]"
          >
            Default Explanation Language
          </label>
          <select
            id="default-language"
            value={defaultLanguage}
            onChange={(e) => setDefaultLanguage(e.target.value as LanguageMode)}
            className="w-full rounded-lg border border-[#d6cbbd] bg-white px-3 py-2 text-sm text-[#1c1917] focus:border-[#9a3412] focus:outline-none"
          >
            {LANGUAGE_MODES.map((lang) => (
              <option key={lang.id} value={lang.id}>
                {lang.label}
              </option>
            ))}
          </select>
        </div>
      </div>

      {/* Custom Model ID Override */}
      <div>
        <label
          htmlFor="custom-model-id"
          className="mb-1 block text-xs font-medium text-[#57534e]"
        >
          Custom / Override Model ID (optional — e.g. <code>deepseek-r1:14b</code>,{" "}
          <code>gpt-4o</code>, or preview model ID)
        </label>
        <input
          id="custom-model-id"
          type="text"
          value={customModelInput}
          onChange={(e) => setCustomModelInput(e.target.value)}
          placeholder={`Using preset: ${aiModel}`}
          className="w-full rounded-lg border border-[#d6cbbd] bg-white px-3 py-1.5 font-mono text-xs text-[#1c1917] placeholder:text-[#a8a29e] focus:border-[#9a3412] focus:outline-none"
        />
      </div>

      {/* Model Context Limit & Unlocked Abilities Card */}
      {activeCatalogEntry && (
        <div className="rounded-xl border border-amber-200/80 bg-[#fff7ed]/60 p-3.5 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1.5 font-semibold text-[#1c1917]">
              <Cpu className="h-3.5 w-3.5 text-[#9a3412]" />
              {activeCatalogEntry.label}
            </span>
            <span className="rounded-full border border-amber-300 bg-white px-2 py-0.5 text-[10px] font-semibold text-[#9a3412]">
              {activeCatalogEntry.tier}
            </span>
          </div>

          <div className="mt-1.5 flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-[#57534e]">
            <span>
              <strong>Context Limit:</strong> {activeCatalogEntry.contextLimit}
            </span>
            <span>
              <strong>Max Output:</strong> {activeCatalogEntry.outputLimit}
            </span>
          </div>

          <p className="mt-1.5 leading-relaxed text-[#44403c]">
            {activeCatalogEntry.summary}
          </p>

          <div className="mt-2 flex flex-wrap gap-1">
            {activeCatalogEntry.abilities.map((ab) => (
              <span
                key={ab}
                className="inline-flex items-center gap-1 rounded-md border border-[#e5dfd5] bg-white px-2 py-0.5 text-[10px] font-medium text-[#1c1917]"
              >
                <Sparkles className="h-2.5 w-2.5 text-[#0f766e]" />
                {ab}
              </span>
            ))}
          </div>
        </div>
      )}

      {aiProvider !== "gemini" && (
        <div className="rounded-lg border border-[#e5dfd5] bg-[#faf8f5] px-3 py-2 text-[11px] text-[#57534e]">
          Note: When using {providerMeta.shortLabel}, all explanations, doubts,
          notes, OCR, Bloom&apos;s tests, and grading run on{" "}
          <strong>{effectiveModelId}</strong>. Real-time Live Voice WebSocket &amp;
          Gemini Natural TTS automatically use your Gemini key if configured, or
          fall back cleanly to Push-to-Talk &amp; browser speech.
        </div>
      )}

      {/* Google Drive Integration */}
      <div className="space-y-2.5 rounded-xl border border-[#e5dfd5] bg-[#faf8f5] p-3.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 text-sm font-semibold text-[#1c1917]">
            <HardDrive className="h-4 w-4 shrink-0 text-[#0f766e]" />
            <span>
              Google Drive Video Storage (<code>drive.file</code>)
            </span>
          </div>
          {driveConnectedEmail && hasDriveSessionToken && (
            <span className="inline-flex items-center gap-1 rounded-full border border-teal-200 bg-teal-50 px-2.5 py-0.5 text-[11px] font-medium text-teal-800">
              <CheckCircle2 className="h-3 w-3" />
              Connected to Google Drive
              {driveConnectedEmail !== "Connected"
                ? ` (${driveConnectedEmail})`
                : ""}
            </span>
          )}
          {driveConnectedEmail && !hasDriveSessionToken && (
            <span className="inline-flex items-center gap-1 rounded-full border border-amber-200 bg-amber-50 px-2.5 py-0.5 text-[11px] font-medium text-amber-900">
              <ShieldAlert className="h-3 w-3" />
              Session expired
              {driveConnectedEmail !== "Connected"
                ? ` (${driveConnectedEmail})`
                : ""}
            </span>
          )}
        </div>

        {!effectiveDriveClientId ? (
          <p className="text-xs text-[#57534e]">
            Add <code>NEXT_PUBLIC_GOOGLE_CLIENT_ID</code> to{" "}
            <code>.env.local</code> to enable 1-click Google Drive uploads.
          </p>
        ) : (
          <div className="flex flex-wrap items-center gap-2">
            {driveConnectedEmail && !hasDriveSessionToken && (
              <button
                type="button"
                onClick={handleConnectDrive}
                disabled={connectingDrive}
                className="inline-flex items-center gap-1.5 rounded-lg border border-amber-300 bg-amber-50 px-3 py-1.5 text-xs font-semibold text-amber-950 shadow-2xs hover:bg-amber-100 disabled:opacity-50"
              >
                {connectingDrive && (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                )}
                Re-sign in with Google Drive
              </button>
            )}
            {driveConnectedEmail ? (
              <button
                type="button"
                onClick={handleDisconnectDrive}
                className="rounded-lg border border-rose-200 bg-white px-3 py-1.5 text-xs font-medium text-rose-700 hover:bg-rose-50"
              >
                Disconnect
              </button>
            ) : (
              <button
                type="button"
                onClick={handleConnectDrive}
                disabled={connectingDrive}
                className="inline-flex items-center gap-1.5 rounded-lg border border-[#d6cbbd] bg-white px-3 py-1.5 text-xs font-semibold text-[#1c1917] shadow-2xs hover:bg-[#f3efe9] disabled:opacity-50"
              >
                {connectingDrive && (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                )}
                Sign in with Google Drive
              </button>
            )}
            <span className="text-[11px] text-[#78716c]">
              Uses least-privilege <code>drive.file</code> scope only.
            </span>
          </div>
        )}
      </div>
      </div>

      <div className="shrink-0 space-y-3 border-t border-[#e5dfd5] bg-white px-6 py-4">
        {testResult && (
          <div
            className={`rounded-lg border px-3 py-2 text-xs ${
              testResult.ok
                ? "border-emerald-200 bg-emerald-50 text-emerald-800"
                : "border-rose-200 bg-rose-50 text-rose-800"
            }`}
          >
            {testResult.message}
          </div>
        )}

        {error && (
          <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-800">
            {error}
          </div>
        )}

        <div className="flex flex-wrap items-center justify-between gap-2">
          <button
            type="button"
            onClick={handleTestConnection}
            disabled={testing || !canTest}
            className="inline-flex items-center gap-2 rounded-lg border border-[#d6cbbd] bg-[#faf8f5] px-3.5 py-2 text-sm font-medium text-[#1c1917] transition-colors hover:bg-[#f3efe9] disabled:opacity-50"
          >
            {testing && <Loader2 className="h-4 w-4 animate-spin" />}
            Test Connection
          </button>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg px-3.5 py-2 text-sm font-medium text-[#57534e] hover:bg-[#f3efe9]"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving}
              className="inline-flex items-center gap-2 rounded-lg bg-[#1c1917] px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-[#292524] disabled:opacity-50"
            >
              {saving && <Loader2 className="h-4 w-4 animate-spin" />}
              Save Settings
            </button>
          </div>
        </div>
      </div>
    </form>
  );
}

export function SettingsModal({
  open,
  onClose,
  settings,
  onSaved,
}: SettingsModalProps) {
  return (
    <ModalDialog
      open={open}
      onClose={onClose}
      title="AI & Study Settings (BYOK)"
      subtitle="API keys and endpoints are stored locally in SQLite and only sent directly to your chosen provider."
      maxWidthClass="max-w-2xl"
      scrollableBody={false}
    >
      {open && (
        <SettingsForm
          onClose={onClose}
          settings={settings}
          onSaved={onSaved}
        />
      )}
    </ModalDialog>
  );
}
