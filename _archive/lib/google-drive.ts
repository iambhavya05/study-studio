"use client";

const DRIVE_SCOPE =
  "https://www.googleapis.com/auth/drive.file https://www.googleapis.com/auth/userinfo.email";
export const NOTEBOOK_SCOPE =
  "https://www.googleapis.com/auth/notebook https://www.googleapis.com/auth/userinfo.email";
const SESSION_TOKEN_KEY = "study_studio_drive_token_v1";
const NOTEBOOK_SESSION_TOKEN_KEY = "study_studio_notebook_token_v1";

export const ENV_GOOGLE_CLIENT_ID = (
  process.env.NEXT_PUBLIC_GOOGLE_CLIENT_ID || ""
).trim();

export function getEffectiveGoogleClientId(fallback?: string): string {
  return ENV_GOOGLE_CLIENT_ID || (fallback || "").trim();
}

interface GisTokenClient {
  requestAccessToken: (opts?: { prompt?: string }) => void;
}

interface GisGlobal {
  accounts?: {
    oauth2?: {
      initTokenClient: (cfg: {
        client_id: string;
        scope: string;
        callback: (resp: {
          access_token?: string;
          expires_in?: number;
          error?: string;
          error_description?: string;
        }) => void;
        error_callback?: (err: { type: string; message?: string }) => void;
      }) => GisTokenClient;
    };
  };
}

let cachedToken: { token: string; expiresAt: number; clientId: string } | null =
  null;

function readSessionToken(clientId: string): string | null {
  if (
    cachedToken &&
    cachedToken.clientId === clientId &&
    cachedToken.expiresAt > Date.now() + 60_000
  ) {
    return cachedToken.token;
  }
  if (typeof window === "undefined") return null;
  try {
    const raw = window.sessionStorage.getItem(SESSION_TOKEN_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as {
      token?: string;
      expiresAt?: number;
      clientId?: string;
    };
    if (
      parsed.token &&
      parsed.clientId === clientId &&
      typeof parsed.expiresAt === "number" &&
      parsed.expiresAt > Date.now() + 60_000
    ) {
      cachedToken = {
        token: parsed.token,
        expiresAt: parsed.expiresAt,
        clientId,
      };
      return parsed.token;
    }
  } catch {
    // ignore storage errors
  }
  return null;
}

function writeSessionToken(token: string, expiresAt: number, clientId: string) {
  cachedToken = { token, expiresAt, clientId };
  if (typeof window === "undefined") return;
  try {
    window.sessionStorage.setItem(
      SESSION_TOKEN_KEY,
      JSON.stringify({ token, expiresAt, clientId })
    );
  } catch {
    // ignore storage errors
  }
}

export function clearDriveTokenCache() {
  cachedToken = null;
  if (typeof window === "undefined") return;
  try {
    window.sessionStorage.removeItem(SESSION_TOKEN_KEY);
  } catch {
    // ignore storage errors
  }
}

export function hasValidCachedDriveToken(clientId?: string): boolean {
  const trimmed = getEffectiveGoogleClientId(clientId);
  if (!trimmed) return false;
  return Boolean(readSessionToken(trimmed));
}

let gisLoadPromise: Promise<void> | null = null;

function loadGisScript(): Promise<void> {
  if (typeof window === "undefined") {
    return Promise.reject(new Error("Browser required for Google Drive OAuth."));
  }
  const g = (window as unknown as { google?: GisGlobal }).google;
  if (g?.accounts?.oauth2) return Promise.resolve();

  if (gisLoadPromise) return gisLoadPromise;

  gisLoadPromise = new Promise<void>((resolve, reject) => {
    const finishResolve = () => {
      window.clearTimeout(timer);
      resolve();
    };
    const finishReject = (msg: string) => {
      window.clearTimeout(timer);
      gisLoadPromise = null;
      reject(new Error(msg));
    };

    const timer = window.setTimeout(() => {
      finishReject("Timed out loading Google Identity Services script.");
    }, 15_000);

    const existing = document.querySelector<HTMLScriptElement>(
      'script[src="https://accounts.google.com/gsi/client"]'
    );
    if (existing) {
      if (existing.dataset.gisError === "1") {
        existing.remove();
      } else if (existing.dataset.gisLoaded === "1") {
        const loadedGlobal = (window as unknown as { google?: GisGlobal }).google;
        if (loadedGlobal?.accounts?.oauth2) {
          finishResolve();
        } else {
          finishReject("Google Identity Services script loaded without oauth2.");
        }
        return;
      } else {
        existing.addEventListener(
          "load",
          () => {
            existing.dataset.gisLoaded = "1";
            finishResolve();
          },
          { once: true }
        );
        existing.addEventListener(
          "error",
          () => {
            existing.dataset.gisError = "1";
            finishReject("Failed to load Google Identity Services script.");
          },
          { once: true }
        );
        return;
      }
    }

    const script = document.createElement("script");
    script.src = "https://accounts.google.com/gsi/client";
    script.async = true;
    script.defer = true;
    script.onload = () => {
      script.dataset.gisLoaded = "1";
      finishResolve();
    };
    script.onerror = () => {
      script.dataset.gisError = "1";
      finishReject("Failed to load Google Identity Services script.");
    };
    document.head.appendChild(script);
  });

  return gisLoadPromise;
}

export async function requestDriveAccessToken(
  clientId?: string,
  interactivePrompt = ""
): Promise<string> {
  const trimmed = getEffectiveGoogleClientId(clientId);
  if (!trimmed) {
    throw new Error(
      "Missing NEXT_PUBLIC_GOOGLE_CLIENT_ID in .env.local for Google Drive sign-in."
    );
  }

  if (!interactivePrompt) {
    const validCached = readSessionToken(trimmed);
    if (validCached) {
      return validCached;
    }
  }

  await loadGisScript();
  const g = (window as unknown as { google?: GisGlobal }).google;
  if (!g?.accounts?.oauth2) {
    throw new Error("Google Identity Services did not initialize.");
  }

  return new Promise((resolve, reject) => {
    let settled = false;
    const finishReject = (msg: string) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      reject(new Error(msg));
    };

    const timer = window.setTimeout(
      () => {
        finishReject(
          "Google Drive sign-in timed out. Please allow popups and try again."
        );
      },
      interactivePrompt ? 120_000 : 30_000
    );

    const client = g.accounts!.oauth2!.initTokenClient({
      client_id: trimmed,
      scope: DRIVE_SCOPE,
      callback: (resp) => {
        if (settled) return;
        settled = true;
        window.clearTimeout(timer);
        if (resp.error || !resp.access_token) {
          reject(
            new Error(
              resp.error_description ||
                resp.error ||
                "Google Drive authorization was cancelled."
            )
          );
          return;
        }
        const ttl = (resp.expires_in || 3500) * 1000;
        writeSessionToken(resp.access_token, Date.now() + ttl, trimmed);
        resolve(resp.access_token);
      },
      error_callback: (err) => {
        const detail =
          err.type === "popup_closed"
            ? "Google Drive sign-in popup was closed before completing."
            : err.type === "popup_failed_to_open"
              ? "Google Drive sign-in popup was blocked by your browser. Please allow popups and retry."
              : err.message || `Google Drive sign-in failed (${err.type}).`;
        finishReject(detail);
      },
    });
    client.requestAccessToken({ prompt: interactivePrompt });
  });
}

export async function requestNotebookAccessToken(
  clientId?: string,
  interactivePrompt = ""
): Promise<string> {
  const trimmed = getEffectiveGoogleClientId(clientId);
  if (!trimmed) {
    throw new Error(
      "Missing Google OAuth Client ID for Gemini Notebook API sign-in."
    );
  }

  if (!interactivePrompt && typeof window !== "undefined") {
    try {
      const raw = window.sessionStorage.getItem(NOTEBOOK_SESSION_TOKEN_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as {
          token?: string;
          expiresAt?: number;
          clientId?: string;
        };
        if (
          parsed.token &&
          parsed.clientId === trimmed &&
          typeof parsed.expiresAt === "number" &&
          parsed.expiresAt > Date.now() + 60_000
        ) {
          return parsed.token;
        }
      }
    } catch {
      // Ignore storage access issues
    }
  }

  await loadGisScript();
  const g = (window as unknown as { google?: GisGlobal }).google;
  if (!g?.accounts?.oauth2) {
    throw new Error("Google Identity Services did not initialize.");
  }

  return new Promise((resolve, reject) => {
    let settled = false;
    const finishReject = (msg: string) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      reject(new Error(msg));
    };

    const timer = window.setTimeout(
      () => {
        finishReject(
          "Google Notebook sign-in timed out. Please allow popups and try again."
        );
      },
      interactivePrompt ? 120_000 : 30_000
    );

    const client = g.accounts!.oauth2!.initTokenClient({
      client_id: trimmed,
      scope: NOTEBOOK_SCOPE,
      callback: (resp) => {
        if (settled) return;
        settled = true;
        window.clearTimeout(timer);
        if (resp.error || !resp.access_token) {
          reject(
            new Error(
              resp.error_description ||
                resp.error ||
                "Google Notebook authorization was cancelled."
            )
          );
          return;
        }
        const ttl = (resp.expires_in || 3500) * 1000;
        try {
          window.sessionStorage.setItem(
            NOTEBOOK_SESSION_TOKEN_KEY,
            JSON.stringify({
              token: resp.access_token,
              expiresAt: Date.now() + ttl,
              clientId: trimmed,
            })
          );
        } catch {
          // Ignore storage error
        }
        resolve(resp.access_token);
      },
      error_callback: (err) => {
        const detail =
          err.type === "popup_closed"
            ? "Google Notebook sign-in popup was closed before completing."
            : err.type === "popup_failed_to_open"
              ? "Google Notebook sign-in popup was blocked by your browser."
              : err.message || `Google Notebook sign-in failed (${err.type}).`;
        finishReject(detail);
      },
    });
    client.requestAccessToken({ prompt: interactivePrompt });
  });
}

export async function fetchDriveUserEmail(
  accessToken: string
): Promise<string> {
  const res = await fetch("https://www.googleapis.com/oauth2/v3/userinfo", {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  if (res.status === 401) {
    clearDriveTokenCache();
    return "";
  }
  if (!res.ok) return "";
  const data = (await res.json()) as { email?: string };
  return data.email || "";
}

async function findOrCreateFolder(
  accessToken: string,
  name: string,
  parentId?: string
): Promise<string> {
  const escaped = name.replace(/\\/g, "\\\\").replace(/'/g, "\\'");
  const escapedParent = parentId
    ? parentId.replace(/\\/g, "\\\\").replace(/'/g, "\\'")
    : undefined;
  const parentFilter = escapedParent
    ? ` and '${escapedParent}' in parents`
    : "";
  const q = `name='${escaped}' and mimeType='application/vnd.google-apps.folder' and trashed=false${parentFilter}`;
  const searchRes = await fetch(
    `https://www.googleapis.com/drive/v3/files?q=${encodeURIComponent(q)}&fields=files(id,name)`,
    {
      headers: { Authorization: `Bearer ${accessToken}` },
    }
  );
  if (!searchRes.ok) {
    if (searchRes.status === 401) {
      clearDriveTokenCache();
    }
    throw new Error(`Google Drive folder lookup failed (${searchRes.status}).`);
  }
  const searchJson = (await searchRes.json()) as {
    files?: { id: string; name: string }[];
  };
  if (searchJson.files && searchJson.files.length > 0) {
    return searchJson.files[0].id;
  }

  const createRes = await fetch("https://www.googleapis.com/drive/v3/files", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${accessToken}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      name,
      mimeType: "application/vnd.google-apps.folder",
      ...(parentId ? { parents: [parentId] } : {}),
    }),
  });
  if (!createRes.ok) {
    if (createRes.status === 401) {
      clearDriveTokenCache();
    }
    throw new Error(`Failed to create Drive folder "${name}".`);
  }
  const created = (await createRes.json()) as { id: string };
  return created.id;
}

export async function uploadRecordingToDrive(params: {
  clientId?: string;
  subjectTitle: string;
  fileName: string;
  blob: Blob;
  onProgress?: (pct: number) => void;
}): Promise<{ fileId: string; webViewLink: string }> {
  const token = await requestDriveAccessToken(params.clientId);

  const rootFolderId = await findOrCreateFolder(
    token,
    "Study Studio Recordings"
  );
  const subjectFolderId = await findOrCreateFolder(
    token,
    params.subjectTitle,
    rootFolderId
  );

  // Initiate Google Drive Resumable Upload
  const initRes = await fetch(
    "https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&fields=id,webViewLink",
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json; charset=UTF-8",
        "X-Upload-Content-Type": params.blob.type || "video/webm",
        "X-Upload-Content-Length": String(params.blob.size),
      },
      body: JSON.stringify({
        name: params.fileName,
        parents: [subjectFolderId],
        mimeType: params.blob.type || "video/webm",
      }),
    }
  );

  if (!initRes.ok) {
    if (initRes.status === 401) {
      clearDriveTokenCache();
    }
    throw new Error(`Drive upload initiation failed (${initRes.status}).`);
  }

  const uploadUrl = initRes.headers.get("Location");
  if (!uploadUrl) {
    throw new Error("Drive did not return a resumable upload URL.");
  }

  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("PUT", uploadUrl, true);
    xhr.setRequestHeader(
      "Content-Type",
      params.blob.type || "video/webm"
    );

    xhr.upload.onprogress = (ev) => {
      if (ev.lengthComputable && params.onProgress) {
        params.onProgress(Math.round((ev.loaded / ev.total) * 100));
      }
    };

    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        try {
          const json = JSON.parse(xhr.responseText) as {
            id: string;
            webViewLink?: string;
          };
          resolve({
            fileId: json.id,
            webViewLink:
              json.webViewLink ||
              `https://drive.google.com/file/d/${json.id}/view`,
          });
        } catch {
          reject(new Error("Invalid JSON response from Google Drive upload."));
        }
      } else {
        if (xhr.status === 401) {
          clearDriveTokenCache();
        }
        reject(new Error(`Drive upload failed with status ${xhr.status}.`));
      }
    };

    xhr.onerror = () =>
      reject(new Error("Network error during Google Drive upload."));

    xhr.send(params.blob);
  });
}
