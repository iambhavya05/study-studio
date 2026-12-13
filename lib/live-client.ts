"use client";

import { GoogleGenAI, Modality, type LiveServerMessage, type Session } from "@google/genai";

export interface LiveClientCallbacks {
  onStatusChange: (
    status: "connecting" | "connected" | "error" | "closed",
    detail?: string
  ) => void;
  onUserTranscriptPartial: (text: string) => void;
  onAiTranscriptPartial: (text: string) => void;
  onTurnCommitted: (speaker: "user" | "ai", finalText: string) => void;
  onAiSpeakingChange: (speaking: boolean) => void;
}

function downsampleTo16k(
  float32: Float32Array,
  inputRate: number
): Int16Array {
  if (inputRate === 16000) {
    const out = new Int16Array(float32.length);
    for (let i = 0; i < float32.length; i++) {
      const s = Math.max(-1, Math.min(1, float32[i]));
      out[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
    }
    return out;
  }
  const ratio = inputRate / 16000;
  const newLength = Math.round(float32.length / ratio);
  const out = new Int16Array(newLength);
  for (let i = 0; i < newLength; i++) {
    const idx = Math.min(float32.length - 1, Math.floor(i * ratio));
    const s = Math.max(-1, Math.min(1, float32[idx]));
    out[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
  }
  return out;
}

function int16ToBase64(pcm: Int16Array): string {
  const bytes = new Uint8Array(pcm.buffer);
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function base64ToFloat32Pcm24k(b64: string): Float32Array {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  const view = new DataView(bytes.buffer);
  const samples = Math.floor(bytes.length / 2);
  const out = new Float32Array(samples);
  for (let i = 0; i < samples; i++) {
    out[i] = view.getInt16(i * 2, true) / 32768;
  }
  return out;
}

export class GeminiLiveVoiceClient {
  private session: Session | null = null;
  private inputCtx: AudioContext | null = null;
  private outputCtx: AudioContext | null = null;
  private micStream: MediaStream | null = null;
  private processor: ScriptProcessorNode | null = null;
  private sourceNode: MediaStreamAudioSourceNode | null = null;
  private aiDestNode: MediaStreamAudioDestinationNode | null = null;
  private activeSources = new Set<AudioBufferSourceNode>();
  private nextPlayTime = 0;
  private muted = false;
  private closed = false;
  private ownsMicStream = true;
  private userBuffer = "";
  private aiBuffer = "";
  private callbacks: LiveClientCallbacks;

  constructor(callbacks: LiveClientCallbacks) {
    this.callbacks = callbacks;
  }

  getAiAudioStream(): MediaStream | null {
    return this.aiDestNode?.stream ?? null;
  }

  setMuted(muted: boolean) {
    this.muted = muted;
  }

  async connect(params: {
    tokenOrKey: string;
    isEphemeral: boolean;
    liveModel: string;
    systemPrompt: string;
    existingMicStream?: MediaStream;
    initialPrompt?: string;
  }): Promise<void> {
    this.closed = false;
    this.ownsMicStream = !params.existingMicStream;
    this.callbacks.onStatusChange("connecting");

    try {
      const mic =
        params.existingMicStream ||
        (await navigator.mediaDevices.getUserMedia({
          audio: {
            echoCancellation: true,
            noiseSuppression: true,
            autoGainControl: true,
          },
        }));
      if (this.closed) {
        if (this.ownsMicStream) {
          for (const track of mic.getTracks()) {
            track.stop();
          }
        }
        return;
      }
      this.micStream = mic;

      const outputCtx = new AudioContext({ sampleRate: 24000 });
      this.outputCtx = outputCtx;
      if (outputCtx.state === "suspended") {
        await outputCtx.resume();
      }
      this.aiDestNode = outputCtx.createMediaStreamDestination();

      const ai = new GoogleGenAI({
        apiKey: params.tokenOrKey,
        ...(params.isEphemeral
          ? { httpOptions: { apiVersion: "v1alpha" } }
          : {}),
      });

      const session = await ai.live.connect({
        model: params.liveModel,
        config: {
          responseModalities: [Modality.AUDIO],
          systemInstruction: params.systemPrompt,
          inputAudioTranscription: {},
          outputAudioTranscription: {},
          speechConfig: {
            voiceConfig: {
              prebuiltVoiceConfig: { voiceName: "Kore" },
            },
          },
        },
        callbacks: {
          onopen: () => {
            if (!this.closed) {
              this.callbacks.onStatusChange("connected");
            }
          },
          onmessage: (msg: LiveServerMessage) => {
            this.handleServerMessage(msg);
          },
          onerror: (err: ErrorEvent) => {
            if (!this.closed) {
              this.callbacks.onStatusChange(
                "error",
                err.message || "Live WebSocket connection error."
              );
            }
          },
          onclose: () => {
            if (!this.closed) {
              this.close(this.ownsMicStream);
              this.callbacks.onStatusChange("closed");
            }
          },
        },
      });

      if (this.closed) {
        try {
          session.close();
        } catch {
          // ignore
        }
        this.close(this.ownsMicStream);
        return;
      }

      this.session = session;

      // Capture mic audio & stream 16kHz PCM frames
      const inputCtx = new AudioContext();
      this.inputCtx = inputCtx;
      if (inputCtx.state === "suspended") {
        await inputCtx.resume();
      }
      const source = inputCtx.createMediaStreamSource(mic);
      this.sourceNode = source;
      const processor = inputCtx.createScriptProcessor(4096, 1, 1);
      this.processor = processor;

      processor.onaudioprocess = (e) => {
        if (this.closed || this.muted || !this.session) return;
        const inputData = e.inputBuffer.getChannelData(0);
        const pcm16 = downsampleTo16k(inputData, inputCtx.sampleRate);
        const b64 = int16ToBase64(pcm16);
        try {
          this.session.sendRealtimeInput({
            audio: {
              data: b64,
              mimeType: "audio/pcm;rate=16000",
            },
          });
        } catch {
          // Ignore send errors on closing socket
        }
      };

      source.connect(processor);
      processor.connect(inputCtx.destination);

      if (params.initialPrompt) {
        session.sendClientContent({
          turns: params.initialPrompt,
          turnComplete: true,
        });
      }
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : "Failed to start Live Voice.";
      this.close(this.ownsMicStream);
      this.callbacks.onStatusChange("error", msg);
      throw err;
    }
  }

  sendTextTurn(text: string) {
    if (!this.session || !text.trim()) return;
    this.interruptAudio();
    this.session.sendClientContent({
      turns: text.trim(),
      turnComplete: true,
    });
    this.callbacks.onTurnCommitted("user", text.trim());
  }

  interruptAudio() {
    for (const src of this.activeSources) {
      try {
        src.stop();
      } catch {
        // ignore
      }
    }
    this.activeSources.clear();
    if (this.outputCtx) {
      this.nextPlayTime = this.outputCtx.currentTime;
    }
    this.callbacks.onAiSpeakingChange(false);
  }

  private flushBuffers() {
    if (this.userBuffer.trim()) {
      this.callbacks.onTurnCommitted("user", this.userBuffer.trim());
      this.userBuffer = "";
      this.callbacks.onUserTranscriptPartial("");
    }
    if (this.aiBuffer.trim()) {
      this.callbacks.onTurnCommitted("ai", this.aiBuffer.trim());
      this.aiBuffer = "";
      this.callbacks.onAiTranscriptPartial("");
    }
  }

  private handleServerMessage(msg: LiveServerMessage) {
    const sc = msg.serverContent;
    if (!sc) return;

    if (sc.interrupted) {
      this.interruptAudio();
    }

    const inText = sc.inputTranscription?.text;
    if (inText) {
      this.userBuffer += inText;
      this.callbacks.onUserTranscriptPartial(this.userBuffer);
    }

    const outText = sc.outputTranscription?.text;
    if (outText) {
      if (this.userBuffer.trim()) {
        this.callbacks.onTurnCommitted("user", this.userBuffer.trim());
        this.userBuffer = "";
        this.callbacks.onUserTranscriptPartial("");
      }
      this.aiBuffer += outText;
      this.callbacks.onAiTranscriptPartial(this.aiBuffer);
    }

    const parts = sc.modelTurn?.parts || [];
    for (const part of parts) {
      if (part.inlineData?.data && this.outputCtx) {
        this.enqueuePcm24k(part.inlineData.data);
      } else if (part.text && !outText) {
        this.aiBuffer += part.text;
        this.callbacks.onAiTranscriptPartial(this.aiBuffer);
      }
    }

    if (sc.turnComplete) {
      this.flushBuffers();
    }
  }

  private enqueuePcm24k(b64: string) {
    const ctx = this.outputCtx;
    if (!ctx) return;

    const float32 = base64ToFloat32Pcm24k(b64);
    const audioBuf = ctx.createBuffer(1, float32.length, 24000);
    audioBuf.copyToChannel(float32 as Float32Array<ArrayBuffer>, 0);

    const src = ctx.createBufferSource();
    src.buffer = audioBuf;
    src.connect(ctx.destination);
    if (this.aiDestNode) {
      src.connect(this.aiDestNode);
    }

    const now = ctx.currentTime;
    const startAt = Math.max(now, this.nextPlayTime);
    this.nextPlayTime = startAt + audioBuf.duration;

    this.activeSources.add(src);
    this.callbacks.onAiSpeakingChange(true);
    src.onended = () => {
      this.activeSources.delete(src);
      if (this.activeSources.size === 0) {
        this.callbacks.onAiSpeakingChange(false);
      }
    };
    src.start(startAt);
  }

  close(stopMicTracks = true) {
    this.closed = true;
    this.flushBuffers();
    this.interruptAudio();

    if (this.processor) {
      this.processor.disconnect();
      this.processor = null;
    }
    if (this.sourceNode) {
      this.sourceNode.disconnect();
      this.sourceNode = null;
    }
    if (this.session) {
      try {
        this.session.close();
      } catch {
        // ignore
      }
      this.session = null;
    }
    if (stopMicTracks && this.micStream) {
      for (const track of this.micStream.getTracks()) {
        track.stop();
      }
    }
    this.micStream = null;
    if (this.inputCtx) {
      void this.inputCtx.close().catch(() => {});
      this.inputCtx = null;
    }
    if (this.outputCtx) {
      void this.outputCtx.close().catch(() => {});
      this.outputCtx = null;
    }
    this.aiDestNode = null;
  }
}
