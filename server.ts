import 'dotenv/config';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import {
  GoogleGenAI,
  ThinkingLevel,
  Type,
  type Content,
  type FunctionDeclaration,
  type GenerateContentParameters,
  type GenerateContentResponse,
} from '@google/genai';
import { INITIAL_PATIENTS } from './src/data/mockPatients.ts';
import {
  ASHA_DUTY_REFERENCE,
  addDaysIso,
  evaluateGuidelines,
  extractAshaDutiesFromComments,
} from './src/data/ashaGuidelines.ts';
import type {
  ActionLogEntry,
  PatientRecord,
  SavedVisitRecord,
  StagedVisitDraft,
  StageType,
} from './src/types/visit.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 3000;
const IS_PRODUCTION = process.env.NODE_ENV === 'production';

// Fallback ladder of active @google/genai models
const MODEL_FALLBACK_LADDER = ['gemini-4-hydrogen', 'gemini-3.1-flash-lite'] as const;
const TTS_FALLBACK_LADDER = ['gemini-3.8-flash-lite-tts', 'gemini-3.8-flash-tts'] as const;
const TRANSCRIBE_FALLBACK_LADDER = [
  'gemini-3.5-transcribe',
  'gemini-3.1-flash-lite',
  'gemini-4-hydrogen',
] as const;
const ALLOWED_TTS_VOICES = new Set(['Kore', 'Zephyr', 'Puck', 'Charon', 'Fenrir']);
const ALLOWED_AUDIO_MIME_TYPES = new Set([
  'audio/webm',
  'audio/mp4',
  'audio/ogg',
  'audio/wav',
  'audio/mpeg',
]);

function sanitizePayload<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function nowTimeLabel(): string {
  return new Date().toLocaleTimeString('en-IN', {
    hour12: false,
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

function getGeminiClient(): GoogleGenAI | null {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
    return null;
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

const rawGeminiApiKey = process.env.GEMINI_API_KEY?.trim();
const ttsAi =
  rawGeminiApiKey && rawGeminiApiKey !== 'MY_GEMINI_API_KEY'
    ? new GoogleGenAI({
        apiKey: rawGeminiApiKey,
        apiVersion: 'v1beta',
        httpOptions: {
          headers: {
            'User-Agent': 'aistudio-build',
          },
        },
      })
    : null;

function isRecoverableGeminiError(err: unknown): boolean {
  const message = err instanceof Error ? err.message : String(err);
  return /\b(503|429|404|500|408)\b|UNAVAILABLE|RESOURCE_EXHAUSTED|NOT_FOUND|INTERNAL|TIMEOUT/i.test(
    message
  );
}

async function withTimeout<T>(promise: Promise<T>, timeoutMs: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          reject(new Error(`TIMEOUT: ${label} exceeded ${timeoutMs}ms`));
        }, timeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

const modelCooldownUntil = new Map<string, number>();

function isQuotaOrNotFoundError(err: unknown): boolean {
  const message = err instanceof Error ? err.message : String(err);
  return /\b(429|404)\b|RESOURCE_EXHAUSTED|NOT_FOUND/i.test(message);
}

function getAttemptModels<T extends readonly string[]>(ladder: T): string[] {
  const now = Date.now();
  const ready = ladder.filter((m) => (modelCooldownUntil.get(m) ?? 0) <= now);
  if (ready.length === 0) return [...ladder];
  // If only one non-cooled-down model remains, allow one quick retry on transient stall
  return ready.length === 1 ? [ready[0], ready[0]] : ready;
}

function markCooldownIfNeeded(model: string, err: unknown): void {
  if (isQuotaOrNotFoundError(err)) {
    modelCooldownUntil.set(model, Date.now() + 5 * 60 * 1000);
  }
}

async function generateContentWithFallback(
  ai: GoogleGenAI,
  params: Omit<GenerateContentParameters, 'model'>
): Promise<GenerateContentResponse> {
  let lastError: unknown;
  for (const model of getAttemptModels(MODEL_FALLBACK_LADDER)) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 22000);
    try {
      const baseConfig =
        model === 'gemini-4-hydrogen' && !params.config?.thinkingConfig
          ? {
              ...params.config,
              thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
            }
          : params.config;
      const config = {
        ...baseConfig,
        abortSignal: controller.signal,
      };
      return await withTimeout(
        ai.models.generateContent({
          ...params,
          config,
          model,
        }),
        22500,
        model
      );
    } catch (err) {
      lastError =
        err instanceof Error && err.name === 'AbortError'
          ? new Error(`TIMEOUT: ${model} exceeded 22000ms`)
          : err;
      markCooldownIfNeeded(model, lastError);
      if (!isRecoverableGeminiError(lastError)) {
        throw lastError;
      }
    } finally {
      clearTimeout(timer);
    }
  }
  throw lastError instanceof Error ? lastError : new Error('All Gemini models failed.');
}

async function generateSpeechWithFallback(
  text: string,
  voiceName: string
): Promise<string> {
  if (!ttsAi) {
    throw new Error('Gemini API key is not configured for speech synthesis.');
  }
  let lastError: unknown;
  for (const model of getAttemptModels(TTS_FALLBACK_LADDER)) {
    try {
      const response = await withTimeout(
        ttsAi.models.generateContent({
          model,
          contents: [
            {
              role: 'user',
              parts: [
                {
                  text,
                  speechMetadata: {
                    style:
                      'Warm, empathetic, natural Indian healthcare companion speaking clear Hinglish and English at a steady conversational pace',
                  },
                } as unknown as Record<string, unknown>,
              ],
            },
          ],
          config: {
            responseModalities: ['AUDIO'],
            speechConfig: {
              voiceConfig: {
                prebuiltVoiceConfig: { voiceName },
              },
            },
          },
        }),
        25000,
        model
      );
      const base64Audio =
        response.candidates?.[0]?.content?.parts?.[0]?.inlineData?.data;
      if (base64Audio) {
        return base64Audio;
      }
      throw new Error('Empty audio payload returned from Gemini TTS.');
    } catch (err) {
      lastError = err;
      markCooldownIfNeeded(model, err);
      if (!isRecoverableGeminiError(err)) {
        throw err;
      }
    }
  }
  throw lastError instanceof Error ? lastError : new Error('All Gemini TTS models failed.');
}

async function transcribeAudioWithFallback(
  ai: GoogleGenAI,
  audioBase64: string,
  mimeType: string
): Promise<string> {
  let lastError: unknown;
  for (const model of getAttemptModels(TRANSCRIBE_FALLBACK_LADDER)) {
    try {
      // gemini-3.5-transcribe requires v1beta; other models use standard v1 client
      const client = model === 'gemini-3.5-transcribe' ? (ttsAi ?? ai) : ai;
      const config =
        model === 'gemini-4-hydrogen'
          ? { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } }
          : undefined;
      const response = await withTimeout(
        client.models.generateContent({
          model,
          contents: {
            parts: [
              {
                inlineData: {
                  mimeType,
                  data: audioBase64,
                },
              },
              {
                text: 'Transcribe this Indian ASHA health worker visit recording. ALWAYS output strictly in Roman/Latin script (Romanized Hinglish or English — NEVER use Devanagari/Hindi script). Keep patient names (like Lakshmi, Sunita, Kavita, Meena, Pooja, Rekha), villages (Rampur, Sonpur, Khedgaon, Devgaon), BP numbers (like 130 by 90), months pregnant/baby, and phrases like "iron ki goli di hai" exact. Return only the spoken transcript text with no extra commentary.',
              },
            ],
          },
          config,
        }),
        20000,
        model
      );
      const text = response.text?.trim() ?? '';
      if (text.length > 0) {
        return text;
      }
      lastError = new Error(`${model} returned empty transcript`);
    } catch (err) {
      lastError = err;
      markCooldownIfNeeded(model, err);
      if (!isRecoverableGeminiError(err)) {
        throw err;
      }
    }
  }
  throw lastError instanceof Error ? lastError : new Error('All Gemini transcription models failed.');
}

function hasFunctionCallPart(content: Content | undefined): boolean {
  return Boolean(content?.parts?.some((p) => Boolean(p.functionCall)));
}

function hasFunctionResponsePart(content: Content | undefined): boolean {
  return Boolean(content?.parts?.some((p) => Boolean(p.functionResponse)));
}

function trimHistorySafely(history: Content[], maxItems = 12): Content[] {
  let start = Math.max(0, history.length - maxItems);
  while (
    start < history.length &&
    (history[start].role !== 'user' || hasFunctionResponsePart(history[start]))
  ) {
    start += 1;
  }
  const sliced = history.slice(start);
  while (sliced.length > 0 && hasFunctionCallPart(sliced[sliced.length - 1])) {
    sliced.pop();
  }
  return sliced;
}

// --- Session state (stateless-friendly: client passes Firestore-synced patients when available) ---
interface SessionState {
  history: Content[];
  stagedDraft: StagedVisitDraft | null;
  lastSavedVisitId: string | null;
  lastSavedPreviousPatient: PatientRecord | null;
  selectedPatientId: string | null;
}

let patients: PatientRecord[] = structuredClone(INITIAL_PATIENTS);
let savedVisits: SavedVisitRecord[] = [
  {
    visitId: 'VIS-900',
    patientId: 'PAT-106',
    patientName: 'Pooja Gond',
    village: 'Sonpur',
    husbandName: 'Vijay Gond',
    stageType: 'pregnant',
    stageMonths: 4,
    bpSystolic: 110,
    bpDiastolic: 70,
    comments: 'ANC registered; 100 IFA tablets started.',
    ashaDutiesCompleted: ['IFA (Iron) tablets issued'],
    riskLevel: 'normal',
    guidelineNotes: [
      'BP 110/70 mmHg is within normal guideline range.',
      'IFA supplementation recorded per ANC protocol.',
    ],
    nextFollowupDate: addDaysIso(14),
    approvalStatus: 'not_required',
    recordedAt: '09:15:00',
    version: 1,
  },
];

let actionLogs: ActionLogEntry[] = [
  {
    id: 'LOG-1',
    timestamp: '09:15:00',
    tool: 'record_visit',
    summary: 'Pooja Gond (Sonpur) · BP 110/70 · Normal',
    latencyMs: 185,
    status: 'ok',
  },
];

const sessions = new Map<string, SessionState>();

function getOrCreateSession(sessionId: string): SessionState {
  if (sessions.size > 200) {
    const oldestKey = sessions.keys().next().value;
    if (oldestKey) sessions.delete(oldestKey);
  }
  let s = sessions.get(sessionId);
  if (!s) {
    s = {
      history: [],
      stagedDraft: null,
      lastSavedVisitId: null,
      lastSavedPreviousPatient: null,
      selectedPatientId: null,
    };
    sessions.set(sessionId, s);
  }
  return s;
}

function sanitizeIncomingPatients(raw: unknown): PatientRecord[] | null {
  if (!Array.isArray(raw) || raw.length === 0) return null;
  const cleaned: PatientRecord[] = [];
  for (const item of raw.slice(0, 50)) {
    if (!item || typeof item !== 'object') continue;
    const r = item as Record<string, unknown>;
    const id = typeof r.id === 'string' ? r.id.trim().slice(0, 32) : '';
    const name = typeof r.name === 'string' ? r.name.trim().slice(0, 100) : '';
    const village = typeof r.village === 'string' ? r.village.trim().slice(0, 80) : '';
    const husbandName = typeof r.husbandName === 'string' ? r.husbandName.trim().slice(0, 100) : '';
    if (!id || !name || !village || !husbandName) continue;
    cleaned.push({
      id,
      name,
      age: Number.isFinite(Number(r.age)) ? Number(r.age) : 25,
      village,
      husbandName,
      stageType: r.stageType === 'baby' ? 'baby' : 'pregnant',
      stageMonths: Number.isFinite(Number(r.stageMonths)) ? Number(r.stageMonths) : 6,
      lastBpSystolic: Number.isFinite(Number(r.lastBpSystolic)) ? Number(r.lastBpSystolic) : 120,
      lastBpDiastolic: Number.isFinite(Number(r.lastBpDiastolic)) ? Number(r.lastBpDiastolic) : 80,
      lastVisitDate:
        typeof r.lastVisitDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(r.lastVisitDate)
          ? r.lastVisitDate
          : new Date().toISOString().slice(0, 10),
      lastComments: typeof r.lastComments === 'string' ? r.lastComments.slice(0, 350) : '',
    });
  }
  return cleaned.length > 0 ? cleaned : null;
}

function pushActionLog(entry: Omit<ActionLogEntry, 'id' | 'timestamp'>): ActionLogEntry {
  const full: ActionLogEntry = {
    id: `LOG-${crypto.randomUUID().slice(0, 8)}`,
    timestamp: nowTimeLabel(),
    ...entry,
  };
  actionLogs = [full, ...actionLogs].slice(0, 60);
  return full;
}

const DEVANAGARI_CONSONANTS: Record<string, string> = {
  क: 'k', ख: 'kh', ग: 'g', घ: 'gh', ङ: 'ng',
  च: 'ch', छ: 'chh', ज: 'j', झ: 'jh', ञ: 'ny',
  ट: 't', ठ: 'th', ड: 'd', ढ: 'dh', ण: 'n',
  त: 't', थ: 'th', द: 'd', ध: 'dh', न: 'n',
  प: 'p', फ: 'ph', ब: 'b', भ: 'bh', म: 'm',
  य: 'y', र: 'r', ल: 'l', ळ: 'l', व: 'v',
  श: 'sh', ष: 'sh', स: 's', ह: 'h',
  क़: 'q', ख़: 'kh', ग़: 'g', ज़: 'z', ड़: 'd', ढ़: 'dh', फ़: 'f',
};

const DEVANAGARI_VOWELS: Record<string, string> = {
  अ: 'a', आ: 'a', इ: 'i', ई: 'i', उ: 'u', ऊ: 'u',
  ऋ: 'ri', ए: 'e', ऐ: 'ai', ओ: 'o', औ: 'au',
};

const DEVANAGARI_MATRAS: Record<string, string> = {
  '\u093e': 'a', '\u093f': 'i', '\u0940': 'i', '\u0941': 'u', '\u0942': 'u',
  '\u0943': 'ri', '\u0947': 'e', '\u0948': 'ai', '\u094b': 'o', '\u094c': 'au',
};

function transliterateDevanagariToLatin(input: string): string {
  if (!/[\u0900-\u097f]/.test(input)) {
    return input;
  }
  const chars = Array.from(input);
  let out = '';
  for (let i = 0; i < chars.length; i += 1) {
    const ch = chars[i];
    const next = chars[i + 1];
    if (DEVANAGARI_CONSONANTS[ch]) {
      out += DEVANAGARI_CONSONANTS[ch];
      if (next === '\u094d') {
        // Virama suppresses inherent vowel
        i += 1;
      } else if (next && DEVANAGARI_MATRAS[next]) {
        out += DEVANAGARI_MATRAS[next];
        i += 1;
      } else if (next && next !== ' ' && DEVANAGARI_CONSONANTS[next]) {
        out += 'a';
      }
      continue;
    }
    if (DEVANAGARI_VOWELS[ch]) {
      out += DEVANAGARI_VOWELS[ch];
      continue;
    }
    if (ch === '\u0902' || ch === '\u0901') {
      out += 'n';
      continue;
    }
    if (ch === '\u093c') {
      // Nukta already handled or ignored
      continue;
    }
    out += ch;
  }
  return out;
}

function normalizeForMatch(input: string): string {
  const latin = transliterateDevanagariToLatin(input).toLowerCase();
  return latin
    .replace(/x/g, 'ksh')
    .replace(/aa/g, 'a')
    .replace(/ee/g, 'i')
    .replace(/oo/g, 'u')
    .replace(/w/g, 'v')
    .replace(/ph/g, 'f')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function matchesNormalizedField(targetRaw: string, queryNorm: string): boolean {
  if (!queryNorm) return true;
  const targetNorm = normalizeForMatch(targetRaw);
  if (targetNorm.includes(queryNorm)) return true;
  const queryStem = queryNorm.replace(/[aeiou\s]/g, '');
  const targetStem = targetNorm.replace(/[aeiou\s]/g, '');
  return queryStem.length >= 3 && targetStem.includes(queryStem);
}

function findMatchingPatients(
  patientList: PatientRecord[],
  queryName?: string,
  village?: string,
  husbandName?: string,
  selectedPatientId?: string | null
): PatientRecord[] {
  const qName = normalizeForMatch(queryName ?? '');
  const qVillage = normalizeForMatch(village ?? '');
  const qHusband = normalizeForMatch(husbandName ?? '');

  if (selectedPatientId) {
    const exact = patientList.find((p) => p.id === selectedPatientId);
    if (exact && matchesNormalizedField(exact.name, qName)) {
      return [exact];
    }
  }

  let matches = patientList.filter(
    (p) =>
      matchesNormalizedField(p.name, qName) &&
      matchesNormalizedField(p.village, qVillage) &&
      matchesNormalizedField(p.husbandName, qHusband)
  );

  if (matches.length === 0 && qName) {
    const firstToken = qName.split(/\s+/)[0];
    matches = patientList.filter((p) => matchesNormalizedField(p.name, firstToken));
    if (qVillage) {
      const vFiltered = matches.filter((p) => matchesNormalizedField(p.village, qVillage));
      if (vFiltered.length > 0) matches = vFiltered;
    }
    if (qHusband) {
      const hFiltered = matches.filter((p) => matchesNormalizedField(p.husbandName, qHusband));
      if (hFiltered.length > 0) matches = hFiltered;
    }
  }
  return matches;
}

function commitDraftToStore(
  draft: StagedVisitDraft,
  session: SessionState,
  activePatients: PatientRecord[]
): {
  savedVisit: SavedVisitRecord;
  updatedPatient: PatientRecord;
  previousPatient: PatientRecord | null;
  logs: ActionLogEntry[];
} {
  const logs: ActionLogEntry[] = [];
  const approvalStatus = draft.requiresSupervisorApproval ? 'pending' : 'not_required';
  const savedVisit: SavedVisitRecord = sanitizePayload({
    visitId: `VIS-${crypto.randomUUID().slice(0, 6).toUpperCase()}`,
    patientId: draft.patientId,
    patientName: draft.patientName,
    village: draft.village,
    husbandName: draft.husbandName,
    stageType: draft.stageType,
    stageMonths: draft.stageMonths,
    bpSystolic: draft.bpSystolic,
    bpDiastolic: draft.bpDiastolic,
    comments: draft.comments,
    ashaDutiesCompleted: draft.ashaDutiesCompleted,
    riskLevel: draft.riskLevel,
    guidelineNotes: draft.guidelineNotes,
    nextFollowupDate: draft.nextFollowupDate,
    approvalStatus,
    recordedAt: nowTimeLabel(),
    version: draft.version,
  });

  const previousPatient = activePatients.find((p) => p.id === draft.patientId) ?? null;
  const updatedPatient: PatientRecord = sanitizePayload({
    ...(previousPatient ?? {
      id: draft.patientId,
      name: draft.patientName,
      age: 25,
      village: draft.village,
      husbandName: draft.husbandName,
      stageType: draft.stageType,
      stageMonths: draft.stageMonths,
      lastBpSystolic: draft.bpSystolic,
      lastBpDiastolic: draft.bpDiastolic,
      lastVisitDate: new Date().toISOString().slice(0, 10),
      lastComments: draft.comments,
    }),
    stageType: draft.stageType,
    stageMonths: draft.stageMonths,
    lastBpSystolic: draft.bpSystolic,
    lastBpDiastolic: draft.bpDiastolic,
    lastVisitDate: new Date().toISOString().slice(0, 10),
    lastComments: draft.comments,
  });

  savedVisits = [savedVisit, ...savedVisits];
  patients = patients.map((p) => (p.id === draft.patientId ? updatedPatient : p));

  logs.push(
    pushActionLog({
      tool: 'record_visit',
      summary: `${savedVisit.patientName} (${savedVisit.village}) · BP ${savedVisit.bpSystolic}/${savedVisit.bpDiastolic} · v${savedVisit.version}`,
      latencyMs: 142,
      status: savedVisit.riskLevel === 'high_risk' ? 'flagged' : 'ok',
    })
  );

  logs.push(
    pushActionLog({
      tool: 'schedule_followup',
      summary: `Next visit scheduled on ${savedVisit.nextFollowupDate}`,
      latencyMs: 95,
      status: 'ok',
    })
  );

  if (draft.requiresSupervisorApproval) {
    logs.push(
      pushActionLog({
        tool: 'flag_risk',
        summary: `High risk BP ${savedVisit.bpSystolic}/${savedVisit.bpDiastolic} · Awaiting ANM/Supervisor approval`,
        latencyMs: 68,
        status: 'flagged',
      })
    );
  }

  session.lastSavedVisitId = savedVisit.visitId;
  session.lastSavedPreviousPatient = previousPatient ? structuredClone(previousPatient) : null;
  session.stagedDraft = null;
  return { savedVisit, updatedPatient, previousPatient, logs };
}

// --- Gemini Function Declarations ---
const lookupBeneficiaryDecl: FunctionDeclaration = {
  name: 'lookup_beneficiary',
  description:
    'Find a woman beneficiary by name, village, or husband name. Call this before staging a visit when the patient is mentioned.',
  parameters: {
    type: Type.OBJECT,
    properties: {
      queryName: { type: Type.STRING, description: 'Woman patient name spoken by the ASHA worker.' },
      village: { type: Type.STRING, description: 'Optional village name to disambiguate.' },
      husbandName: { type: Type.STRING, description: 'Optional husband name to disambiguate.' },
    },
    required: ['queryName'],
  },
};

const stageVisitDraftDecl: FunctionDeclaration = {
  name: 'stage_visit_draft',
  description:
    'Validate vitals/guidelines and stage (or update) a visit draft for read-back confirmation before saving. Also use this for spoken corrections like "nahi, 140 by 90".',
  parameters: {
    type: Type.OBJECT,
    properties: {
      patientId: { type: Type.STRING, description: 'Matched patient ID, e.g., PAT-101.' },
      stageType: {
        type: Type.STRING,
        description: '"pregnant" if expecting mother, or "baby" if postnatal/infant check.',
      },
      stageMonths: {
        type: Type.NUMBER,
        description: 'Number of months pregnant (1-9) or age of baby in months (0-24).',
      },
      bpSystolic: { type: Type.NUMBER, description: 'Systolic BP in mmHg, e.g., 130.' },
      bpDiastolic: { type: Type.NUMBER, description: 'Diastolic BP in mmHg, e.g., 90.' },
      comments: {
        type: Type.STRING,
        description: 'ASHA duties / visit comments (e.g., "Iron tablets (IFA) given", "ORS given").',
      },
    },
    required: ['patientId', 'stageType', 'stageMonths', 'bpSystolic', 'bpDiastolic', 'comments'],
  },
};

const confirmStagedVisitDecl: FunctionDeclaration = {
  name: 'confirm_staged_visit',
  description:
    'Save the currently staged visit draft after the ASHA worker confirms ("yes", "haan", "save", "correct", "theek hai").',
  parameters: {
    type: Type.OBJECT,
    properties: {
      confirmed: { type: Type.BOOLEAN, description: 'True when user confirms saving.' },
    },
    required: ['confirmed'],
  },
};

const undoLastVisitDecl: FunctionDeclaration = {
  name: 'undo_last_visit',
  description:
    'Undo the last saved visit or discard the active staged draft when user says "undo", "pichla entry hata do", or "cancel".',
  parameters: {
    type: Type.OBJECT,
    properties: {
      reason: { type: Type.STRING, description: 'Reason for undo.' },
    },
    required: ['reason'],
  },
};

const SYSTEM_INSTRUCTION = `You are VoiceVisit, a fast, voice-first AI field assistant for India's ASHA community health workers.
Keep every response SHORT, warm, and clear (1-3 brief sentences max), in Romanized Hinglish or English (matching the worker's style without Devanagari script).

ASHA Worker Reference Duties:
${ASHA_DUTY_REFERENCE.map((g) => `${g.category}: ${g.duties.join('; ')}`).join('\n')}

Workflow Rules:
1. When the ASHA worker mentions a patient (even if spoken/typed in Hindi/Marathi script like "लक्ष्मी"), ALWAYS pass \`queryName\`, \`village\`, and \`husbandName\` in Roman/Latin spelling (e.g. "Lakshmi") when calling \`lookup_beneficiary\`.
2. If \`ambiguous\` is true (multiple women match, e.g. two Lakshmis), DO NOT guess. Ask briefly which village or husband's name they mean, listing the candidates clearly.
3. Once a single patient is matched, call \`stage_visit_draft\` with parsed \`stageType\` ("pregnant" or "baby"), \`stageMonths\`, \`bpSystolic\`, \`bpDiastolic\`, and clean \`comments\`.
4. Read back the staged record briefly (Name, Village, Months, BP, Comments, and any High-Risk flag) and ask for confirmation ("Confirm karein?" / "Should I save this?").
5. Never diagnose or prescribe; only cite guideline flags (e.g., "BP 140/90 is above range, flagged for Supervisor/ANM approval").
6. If the worker corrects a value (e.g. "nahi, 140 by 90"), immediately call \`stage_visit_draft\` again on the matched patient with the updated value and read back the updated record.
7. If the worker confirms ("haan", "yes", "theek hai", "save"), call \`confirm_staged_visit\`.
8. If the worker says "undo" or "pichla entry hata do", call \`undo_last_visit\`.
9. If BP is flagged out-of-range by \`stage_visit_draft\`, challenge politely and ask them to repeat the BP reading.`;

const app = express();
app.use(express.json({ limit: '6mb' }));

// Health check for Cloud Run
app.get('/api/health', (_req, res) => {
  res.json({ status: 'ok', timestamp: new Date().toISOString() });
});

app.get('/api/state', (_req, res) => {
  res.json(
    sanitizePayload({
      patients,
      visits: savedVisits,
      actionLogs,
      ashaDuties: ASHA_DUTY_REFERENCE,
    })
  );
});

app.post('/api/visit/chat', async (req, res) => {
  const startedAt = Date.now();
  const body = req.body && typeof req.body === 'object' ? req.body : {};
  const rawMessage = typeof body.message === 'string' ? body.message.trim() : '';
  const sessionId =
    typeof body.sessionId === 'string' && body.sessionId.trim().length > 0
      ? body.sessionId.trim().slice(0, 64)
      : 'default-session';
  const selectedPatientId =
    typeof body.selectedPatientId === 'string' && body.selectedPatientId.trim().length > 0
      ? body.selectedPatientId.trim().slice(0, 32)
      : null;

  if (!rawMessage || rawMessage.length > 800) {
    res.status(400).json({
      error: 'Please enter or speak a valid visit message (1 to 800 characters).',
    });
    return;
  }

  const ai = getGeminiClient();
  if (!ai) {
    res.status(503).json({
      error: 'Gemini API key is not configured on the server. Please configure GEMINI_API_KEY in Settings > Secrets.',
    });
    return;
  }

  const activePatients = sanitizeIncomingPatients(body.patients) ?? patients;

  const session = getOrCreateSession(sessionId);
  if (selectedPatientId && session.selectedPatientId !== selectedPatientId) {
    session.selectedPatientId = selectedPatientId;
    session.stagedDraft = null;
    session.history = [];
  } else if (selectedPatientId && session.stagedDraft && session.stagedDraft.patientId !== selectedPatientId) {
    session.stagedDraft = null;
    session.history = [];
  }

  const turnLogs: ActionLogEntry[] = [];
  let matchedCandidates: PatientRecord[] | undefined;
  let savedVisitResult: SavedVisitRecord | undefined;
  let updatedPatientResult: PatientRecord | undefined;
  let undoneVisitResult: { visitId: string; previousPatient: PatientRecord | null } | undefined;

  const selectedPatientObj = session.selectedPatientId
    ? activePatients.find((p) => p.id === session.selectedPatientId)
    : undefined;

  const stagedSummary = session.stagedDraft
    ? `\n[Active staged draft: ${session.stagedDraft.patientName} (${session.stagedDraft.patientId}), ${session.stagedDraft.stageMonths} mo ${session.stagedDraft.stageType}, BP ${session.stagedDraft.bpSystolic}/${session.stagedDraft.bpDiastolic}, comments: "${session.stagedDraft.comments}", version ${session.stagedDraft.version}]`
    : '';
  const selectedNote = selectedPatientObj
    ? `\n[Active selected patient: ${selectedPatientObj.name} (${selectedPatientObj.id}), Age ${selectedPatientObj.age}, Village ${selectedPatientObj.village}, w/o ${selectedPatientObj.husbandName}, current stage ${selectedPatientObj.stageMonths} mo ${selectedPatientObj.stageType}, last BP ${selectedPatientObj.lastBpSystolic}/${selectedPatientObj.lastBpDiastolic}. Patient is ALREADY matched — do NOT call lookup_beneficiary; call stage_visit_draft directly with patientId "${selectedPatientObj.id}".]`
    : '';

  const userContent: Content = {
    role: 'user',
    parts: [{ text: `${rawMessage}${selectedNote}${stagedSummary}` }],
  };

  const safeHistory = trimHistorySafely(session.history, 8);
  const workingContents: Content[] = [...safeHistory, userContent];
  const tools = [
    {
      functionDeclarations: [
        lookupBeneficiaryDecl,
        stageVisitDraftDecl,
        confirmStagedVisitDecl,
        undoLastVisitDecl,
      ],
    },
  ];

  try {
    let response = await generateContentWithFallback(ai, {
      contents: workingContents,
      config: {
        systemInstruction: SYSTEM_INSTRUCTION,
        tools,
      },
    });

    // Iterative tool-execution loop (max 6 hops)
    let hops = 0;
    while (response.functionCalls && response.functionCalls.length > 0 && hops < 6) {
      hops += 1;
      const modelContent = response.candidates?.[0]?.content;
      if (!modelContent) {
        break;
      }
      workingContents.push(modelContent);

      const functionResponseParts = [];
      for (const call of response.functionCalls) {
        const toolStart = Date.now();
        const args = (call.args && typeof call.args === 'object' ? call.args : {}) as Record<
          string,
          unknown
        >;

        if (call.name === 'lookup_beneficiary') {
          const queryName = typeof args.queryName === 'string' ? args.queryName : '';
          const village = typeof args.village === 'string' ? args.village : undefined;
          const husbandName = typeof args.husbandName === 'string' ? args.husbandName : undefined;
          const matches = findMatchingPatients(
            activePatients,
            queryName,
            village,
            husbandName,
            session.selectedPatientId
          );
          const ambiguous = matches.length > 1;
          if (ambiguous) {
            matchedCandidates = matches;
          } else if (matches.length === 1) {
            session.selectedPatientId = matches[0].id;
            matchedCandidates = undefined;
          }

          turnLogs.push(
            pushActionLog({
              tool: 'lookup_beneficiary',
              summary:
                matches.length === 0
                  ? `No match for "${queryName}"`
                  : ambiguous
                    ? `${matches.length} matches for "${queryName}" — asking disambiguation`
                    : `Matched ${matches[0].name} (${matches[0].village}, w/o ${matches[0].husbandName})`,
              latencyMs: Math.max(12, Date.now() - toolStart),
              status: ambiguous ? 'warning' : matches.length === 0 ? 'warning' : 'ok',
            })
          );

          functionResponseParts.push({
            functionResponse: {
              id: call.id,
              name: call.name,
              response: {
                ambiguous,
                count: matches.length,
                candidates: matches.map((m) => ({
                  id: m.id,
                  name: m.name,
                  age: m.age,
                  village: m.village,
                  husbandName: m.husbandName,
                  currentStage: `${m.stageMonths} months ${m.stageType}`,
                  lastBp: `${m.lastBpSystolic}/${m.lastBpDiastolic}`,
                })),
              },
            },
          });
        } else if (call.name === 'stage_visit_draft') {
          const patientId = typeof args.patientId === 'string' ? args.patientId : '';
          const patient = activePatients.find((p) => p.id === patientId);
          if (!patient) {
            functionResponseParts.push({
              functionResponse: {
                id: call.id,
                name: call.name,
                response: { error: 'Patient ID not found. Call lookup_beneficiary first.' },
              },
            });
            continue;
          }

          const stageType: StageType = args.stageType === 'baby' ? 'baby' : 'pregnant';
          const rawMonths = Number(args.stageMonths);
          const stageMonths = Number.isFinite(rawMonths)
            ? Math.max(0, Math.min(24, Math.round(rawMonths)))
            : patient.stageMonths;
          const bpSystolic = Math.round(Number(args.bpSystolic));
          const bpDiastolic = Math.round(Number(args.bpDiastolic));
          const comments =
            typeof args.comments === 'string' && args.comments.trim().length > 0
              ? args.comments.trim().slice(0, 300)
              : 'Routine home visit check completed.';

          const evalResult = evaluateGuidelines({
            bpSystolic,
            bpDiastolic,
            stageType,
            stageMonths,
            comments,
          });

          if (!evalResult.isValidRange) {
            turnLogs.push(
              pushActionLog({
                tool: 'check_guidelines',
                summary: `Out-of-range BP ${bpSystolic}/${bpDiastolic} challenged`,
                latencyMs: Math.max(15, Date.now() - toolStart),
                status: 'warning',
              })
            );
            functionResponseParts.push({
              functionResponse: {
                id: call.id,
                name: call.name,
                response: {
                  valid: false,
                  riskLevel: evalResult.riskLevel,
                  notes: evalResult.guidelineNotes,
                },
              },
            });
            continue;
          }

          const nextVersion =
            session.stagedDraft && session.stagedDraft.patientId === patient.id
              ? session.stagedDraft.version + 1
              : 1;

          const draft: StagedVisitDraft = sanitizePayload({
            draftId: session.stagedDraft?.draftId ?? `DRF-${crypto.randomUUID().slice(0, 6)}`,
            patientId: patient.id,
            patientName: patient.name,
            village: patient.village,
            husbandName: patient.husbandName,
            stageType,
            stageMonths,
            bpSystolic,
            bpDiastolic,
            comments,
            ashaDutiesCompleted: extractAshaDutiesFromComments(comments),
            riskLevel: evalResult.riskLevel,
            guidelineNotes: evalResult.guidelineNotes,
            nextFollowupDays: evalResult.nextFollowupDays,
            nextFollowupDate: addDaysIso(evalResult.nextFollowupDays),
            requiresSupervisorApproval: evalResult.requiresSupervisorApproval,
            version: nextVersion,
          });

          session.stagedDraft = draft;
          matchedCandidates = undefined;

          turnLogs.push(
            pushActionLog({
              tool: 'check_guidelines',
              summary: `${patient.name} · BP ${bpSystolic}/${bpDiastolic} -> ${evalResult.riskLevel.replace('_', ' ')}`,
              latencyMs: Math.max(18, Date.now() - toolStart),
              status: evalResult.riskLevel === 'high_risk' ? 'flagged' : 'ok',
            })
          );

          functionResponseParts.push({
            functionResponse: {
              id: call.id,
              name: call.name,
              response: {
                valid: true,
                stagedDraft: draft,
              },
            },
          });
        } else if (call.name === 'confirm_staged_visit') {
          if (!session.stagedDraft) {
            functionResponseParts.push({
              functionResponse: {
                id: call.id,
                name: call.name,
                response: { saved: false, message: 'No active staged visit draft to save.' },
              },
            });
            continue;
          }
          const committed = commitDraftToStore(session.stagedDraft, session, activePatients);
          savedVisitResult = committed.savedVisit;
          updatedPatientResult = committed.updatedPatient;
          turnLogs.push(...committed.logs);
          session.selectedPatientId = null;

          functionResponseParts.push({
            functionResponse: {
              id: call.id,
              name: call.name,
              response: {
                saved: true,
                savedVisit: committed.savedVisit,
              },
            },
          });
        } else if (call.name === 'undo_last_visit') {
          if (session.stagedDraft) {
            const discardedName = session.stagedDraft.patientName;
            session.stagedDraft = null;
            turnLogs.push(
              pushActionLog({
                tool: 'undo_entry',
                summary: `Discarded staged draft for ${discardedName}`,
                latencyMs: 14,
                status: 'undone',
              })
            );
            functionResponseParts.push({
              functionResponse: {
                id: call.id,
                name: call.name,
                response: { undone: true, type: 'staged_draft', patientName: discardedName },
              },
            });
          } else if (session.lastSavedVisitId) {
            const targetVisitId = session.lastSavedVisitId;
            const prevPatient = session.lastSavedPreviousPatient;
            const idx = savedVisits.findIndex((v) => v.visitId === targetVisitId);
            let removedName = prevPatient?.name ?? targetVisitId;
            if (idx >= 0) {
              const [removed] = savedVisits.splice(idx, 1);
              removedName = removed.patientName;
            }
            if (prevPatient) {
              patients = patients.map((p) => (p.id === prevPatient.id ? prevPatient : p));
            }
            undoneVisitResult = { visitId: targetVisitId, previousPatient: prevPatient };
            session.lastSavedVisitId = null;
            session.lastSavedPreviousPatient = null;

            turnLogs.push(
              pushActionLog({
                tool: 'undo_entry',
                summary: `Removed visit ${targetVisitId} (${removedName})`,
                latencyMs: 19,
                status: 'undone',
              })
            );
            functionResponseParts.push({
              functionResponse: {
                id: call.id,
                name: call.name,
                response: { undone: true, type: 'saved_visit', visitId: targetVisitId },
              },
            });
          } else {
            functionResponseParts.push({
              functionResponse: {
                id: call.id,
                name: call.name,
                response: { undone: false, message: 'Nothing to undo.' },
              },
            });
          }
        } else {
          functionResponseParts.push({
            functionResponse: {
              id: call.id,
              name: call.name ?? 'unknown_tool',
              response: { error: `Unsupported tool call: ${call.name ?? 'unknown'}` },
            },
          });
        }
      }

      workingContents.push({
        role: 'user',
        parts: functionResponseParts,
      });

      response = await generateContentWithFallback(ai, {
        contents: workingContents,
        config: {
          systemInstruction: SYSTEM_INSTRUCTION,
          tools,
        },
      });
    }

    const replyText =
      response.text?.trim() ||
      'Visit noted. Please confirm the details shown below.';

    const finalModelContent = response.candidates?.[0]?.content;
    const safeModelTail: Content =
      finalModelContent && !hasFunctionCallPart(finalModelContent)
        ? finalModelContent
        : { role: 'model', parts: [{ text: replyText }] };

    session.history = trimHistorySafely([...workingContents, safeModelTail], 14);

    res.json(
      sanitizePayload({
        reply: replyText,
        stagedDraft: session.stagedDraft,
        savedVisit: savedVisitResult,
        updatedPatient: updatedPatientResult,
        undoneVisit: undoneVisitResult,
        candidates: matchedCandidates,
        actionLogs: turnLogs,
        totalLatencyMs: Date.now() - startedAt,
        patients,
        visits: savedVisits,
        allActionLogs: actionLogs,
      })
    );
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unexpected server error';
    console.error('[VoiceVisit Gemini Error]', message);
    res.status(502).json({
      error:
        'Could not process visit with Gemini right now. Please check your API key or try again.',
    });
  }
});

app.post('/api/visit/start', (req, res) => {
  const body = req.body && typeof req.body === 'object' ? req.body : {};
  const sessionId =
    typeof body.sessionId === 'string' && body.sessionId.trim().length > 0
      ? body.sessionId.trim().slice(0, 64)
      : 'default-session';
  const patientId =
    typeof body.patientId === 'string' && body.patientId.trim().length > 0
      ? body.patientId.trim().slice(0, 32)
      : null;

  const session = getOrCreateSession(sessionId);
  session.history = [];
  session.stagedDraft = null;
  session.lastSavedVisitId = null;
  session.lastSavedPreviousPatient = null;
  session.selectedPatientId = patientId;

  res.json({ ok: true, selectedPatientId: session.selectedPatientId });
});

app.post('/api/visit/confirm', (req, res) => {
  const body = req.body && typeof req.body === 'object' ? req.body : {};
  const sessionId =
    typeof body.sessionId === 'string' && body.sessionId.trim().length > 0
      ? body.sessionId.trim().slice(0, 64)
      : 'default-session';
  const activePatients = sanitizeIncomingPatients(body.patients) ?? patients;

  const session = getOrCreateSession(sessionId);
  if (!session.stagedDraft) {
    res.status(400).json({ error: 'No staged visit draft available to confirm.' });
    return;
  }

  const committed = commitDraftToStore(session.stagedDraft, session, activePatients);
  session.selectedPatientId = null;

  res.json(
    sanitizePayload({
      savedVisit: committed.savedVisit,
      updatedPatient: committed.updatedPatient,
      previousPatient: committed.previousPatient,
      logs: committed.logs,
      patients,
      visits: savedVisits,
      allActionLogs: actionLogs,
    })
  );
});

app.post('/api/visit/undo', (req, res) => {
  const body = req.body && typeof req.body === 'object' ? req.body : {};
  const sessionId =
    typeof body.sessionId === 'string' && body.sessionId.trim().length > 0
      ? body.sessionId.trim().slice(0, 64)
      : 'default-session';

  const session = getOrCreateSession(sessionId);
  if (session.stagedDraft) {
    const name = session.stagedDraft.patientName;
    session.stagedDraft = null;
    const log = pushActionLog({
      tool: 'undo_entry',
      summary: `Discarded staged draft for ${name}`,
      latencyMs: 12,
      status: 'undone',
    });
    res.json(
      sanitizePayload({
        undone: true,
        type: 'staged_draft',
        message: `Discarded draft for ${name}.`,
        log,
        patients,
        visits: savedVisits,
        allActionLogs: actionLogs,
      })
    );
    return;
  }

  if (session.lastSavedVisitId) {
    const targetVisitId = session.lastSavedVisitId;
    const prevPatient = session.lastSavedPreviousPatient;
    const idx = savedVisits.findIndex((v) => v.visitId === targetVisitId);
    let removedName = prevPatient?.name ?? targetVisitId;
    if (idx >= 0) {
      const [removed] = savedVisits.splice(idx, 1);
      removedName = removed.patientName;
    }
    if (prevPatient) {
      patients = patients.map((p) => (p.id === prevPatient.id ? prevPatient : p));
    }
    session.lastSavedVisitId = null;
    session.lastSavedPreviousPatient = null;

    const log = pushActionLog({
      tool: 'undo_entry',
      summary: `Undid visit ${targetVisitId} (${removedName})`,
      latencyMs: 15,
      status: 'undone',
    });
    res.json(
      sanitizePayload({
        undone: true,
        type: 'saved_visit',
        undoneVisitId: targetVisitId,
        previousPatient: prevPatient,
        message: `Removed visit for ${removedName}.`,
        log,
        patients,
        visits: savedVisits,
        allActionLogs: actionLogs,
      })
    );
    return;
  }

  res.status(400).json({ error: 'No recent draft or saved visit to undo.' });
});

app.post('/api/supervisor/decision', (req, res) => {
  const body = req.body && typeof req.body === 'object' ? req.body : {};
  const visitId = typeof body.visitId === 'string' ? body.visitId.trim() : '';
  const decision = body.decision === 'approved' || body.decision === 'rejected' ? body.decision : null;

  if (!visitId || !decision) {
    res.status(400).json({ error: 'Valid visitId and decision ("approved" | "rejected") required.' });
    return;
  }

  const idx = savedVisits.findIndex((v) => v.visitId === visitId);
  if (idx < 0) {
    res.status(404).json({ error: 'Visit record not found.' });
    return;
  }

  savedVisits[idx] = {
    ...savedVisits[idx],
    approvalStatus: decision,
  };

  pushActionLog({
    tool: 'supervisor_decision',
    summary: `${savedVisits[idx].patientName} referral ${decision.toUpperCase()} by Supervisor/ANM`,
    latencyMs: 24,
    status: decision === 'approved' ? 'ok' : 'warning',
  });

  res.json(
    sanitizePayload({
      visit: savedVisits[idx],
      visits: savedVisits,
      allActionLogs: actionLogs,
    })
  );
});

app.post('/api/demo/reset', (req, res) => {
  const body = req.body && typeof req.body === 'object' ? req.body : {};
  const sessionId =
    typeof body.sessionId === 'string' && body.sessionId.trim().length > 0
      ? body.sessionId.trim().slice(0, 64)
      : 'default-session';
  sessions.delete(sessionId);
  patients = structuredClone(INITIAL_PATIENTS);
  savedVisits = savedVisits.slice(-1);
  res.json(
    sanitizePayload({
      patients,
      visits: savedVisits,
      allActionLogs: actionLogs,
    })
  );
});

app.post('/api/visit/tts', async (req, res) => {
  const body = req.body && typeof req.body === 'object' ? req.body : {};
  const rawText = typeof body.text === 'string' ? body.text.trim() : '';
  const requestedVoice = typeof body.voice === 'string' ? body.voice.trim() : 'Kore';
  const voiceName = ALLOWED_TTS_VOICES.has(requestedVoice) ? requestedVoice : 'Kore';

  if (!rawText || rawText.length > 800) {
    res.status(400).json({ error: 'Valid text (1 to 800 characters) is required for speech.' });
    return;
  }

  if (!ttsAi) {
    res.status(503).json({
      error: 'Gemini API key is not configured on the server. Please configure GEMINI_API_KEY in Settings > Secrets.',
    });
    return;
  }

  try {
    const audioBase64 = await generateSpeechWithFallback(rawText, voiceName);
    res.json({
      audioBase64,
      mimeType: 'audio/wav',
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Speech synthesis failed';
    console.error('[VoiceVisit TTS Error]', message);
    res.status(502).json({
      error: 'Could not generate natural voice audio right now.',
    });
  }
});

app.post('/api/visit/transcribe', async (req, res) => {
  const startedAt = Date.now();
  const body = req.body && typeof req.body === 'object' ? req.body : {};
  const audioBase64 = typeof body.audioBase64 === 'string' ? body.audioBase64.trim() : '';
  const rawMime = typeof body.mimeType === 'string' ? body.mimeType.trim().toLowerCase() : '';
  const normalizedMime = rawMime.split(';')[0].trim();

  if (!audioBase64 || audioBase64.length < 16 || audioBase64.length > 4_500_000) {
    res.status(400).json({ error: 'Valid audio recording is required.' });
    return;
  }

  if (!ALLOWED_AUDIO_MIME_TYPES.has(normalizedMime)) {
    res.status(400).json({ error: 'Unsupported audio format.' });
    return;
  }

  const ai = getGeminiClient();
  if (!ai) {
    res.status(503).json({
      error: 'Gemini API key is not configured on the server. Please configure GEMINI_API_KEY in Settings > Secrets.',
    });
    return;
  }

  try {
    const transcript = await transcribeAudioWithFallback(ai, audioBase64, normalizedMime);
    if (!transcript) {
      res.status(422).json({ error: 'Could not hear speech clearly. Please hold mic and speak again.' });
      return;
    }

    const transcribeLog = pushActionLog({
      tool: 'transcribe_voice',
      summary: `Transcribed "${transcript.slice(0, 60)}${transcript.length > 60 ? '...' : ''}"`,
      latencyMs: Math.max(25, Date.now() - startedAt),
      status: 'ok',
    });

    res.json({ transcript, actionLog: transcribeLog });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Transcription failed';
    console.error('[VoiceVisit Transcribe Error]', message);
    res.status(502).json({
      error: 'Could not transcribe voice recording right now. Please try again.',
    });
  }
});

async function startServer() {
  if (!IS_PRODUCTION) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, 'dist');
    if (fs.existsSync(distPath)) {
      app.use(express.static(distPath));
      app.get('*', (_req, res) => {
        res.sendFile(path.join(distPath, 'index.html'));
      });
    }
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`VoiceVisit server listening on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
