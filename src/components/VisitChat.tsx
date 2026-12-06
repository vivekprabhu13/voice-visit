import React, { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Check,
  Mic,
  RotateCcw,
  Send,
  ShieldAlert,
  Square,
  UserCheck,
  Volume2,
  X,
} from 'lucide-react';
import type {
  ChatMessage,
  PatientRecord,
  RiskLevel,
  SavedVisitRecord,
  StagedVisitDraft,
} from '../types/visit.ts';

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      const result = typeof reader.result === 'string' ? reader.result : '';
      const commaIdx = result.indexOf(',');
      if (commaIdx >= 0) {
        resolve(result.slice(commaIdx + 1));
      } else {
        reject(new Error('Failed to encode audio recording.'));
      }
    };
    reader.onerror = () => reject(new Error('Failed to read audio recording.'));
    reader.readAsDataURL(blob);
  });
}

function formatDuration(seconds: number): string {
  const mins = Math.floor(seconds / 60);
  const secs = seconds % 60;
  return `${mins}:${secs.toString().padStart(2, '0')}`;
}

interface VisitChatProps {
  messages: ChatMessage[];
  loading: boolean;
  error: string | null;
  selectedPatient: PatientRecord | null;
  onClearSelectedPatient: () => void;
  onSendMessage: (text: string, overridePatientId?: string) => Promise<void>;
  onConfirmDraft: () => Promise<void>;
  onUndoLast: () => Promise<void>;
  onRetryLast: () => void;
  retryLabel?: string;
  onSelectCandidate: (patient: PatientRecord) => Promise<void>;
  speakingMessageId: string | null;
  ttsLoadingId: string | null;
  onToggleSpeak: (messageId: string, text: string) => void;
}

const QUICK_PHRASES = [
  'Lakshmi, saat mahine, BP 130 by 90, iron ki goli di hai',
  'Rampur wali, husband Ramesh',
  'Nahi, 140 by 90',
  'Haan, save kar do',
  'Meena, 6 months baby, BP 116/78, ORS aur weighing kiya',
  'Undo pichla entry',
];

function formatRiskLabel(risk: RiskLevel): string {
  switch (risk) {
    case 'high_risk':
      return 'High Risk · Refer to PHC';
    case 'elevated':
      return 'Elevated · Monitor in 7d';
    case 'out_of_range':
      return 'Out of Range · Re-check';
    default:
      return 'Normal Guideline Range';
  }
}

function getRiskSurfaceClasses(risk: RiskLevel): string {
  switch (risk) {
    case 'high_risk':
      return 'bg-rose-50 text-rose-800 border-rose-200';
    case 'elevated':
      return 'bg-amber-50 text-amber-800 border-amber-200';
    case 'out_of_range':
      return 'bg-amber-50 text-amber-800 border-amber-200';
    default:
      return 'bg-teal-50 text-teal-800 border-teal-200';
  }
}

function StagedDraftCard({
  draft,
  loading,
  onConfirm,
  onDiscard,
}: {
  draft: StagedVisitDraft;
  loading: boolean;
  onConfirm: () => void;
  onDiscard: () => void;
}) {
  return (
    <div className="mt-2.5 rounded-xl border border-slate-200 bg-white p-3.5 text-slate-900">
      <div className="flex items-start justify-between gap-2 border-b border-slate-100 pb-2.5">
        <div>
          <p className="font-display text-sm font-semibold text-slate-900">
            {draft.patientName}
          </p>
          <p className="text-xs text-slate-500">
            {draft.village} · w/o {draft.husbandName}
          </p>
        </div>
        <span className="font-mono-tabular text-xs font-medium text-slate-500">
          v{draft.version}
        </span>
      </div>

      <div className="mt-2.5 grid grid-cols-2 gap-2 text-xs">
        <div className="rounded-lg bg-slate-50 px-2.5 py-2">
          <span className="block text-[11px] text-slate-500">Stage</span>
          <span className="font-medium text-slate-900">
            {draft.stageMonths} mo. {draft.stageType === 'pregnant' ? 'Pregnant' : 'Baby'}
          </span>
        </div>
        <div className="rounded-lg bg-slate-50 px-2.5 py-2">
          <span className="block text-[11px] text-slate-500">Blood Pressure</span>
          <span className="font-mono-tabular font-semibold text-slate-900">
            {draft.bpSystolic}/{draft.bpDiastolic} mmHg
          </span>
        </div>
      </div>

      <div className="mt-2 text-xs">
        <span className="text-slate-500">Comments & ASHA Duties: </span>
        <span className="font-medium text-slate-800">{draft.comments}</span>
      </div>

      <div
        className={`mt-2.5 flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium ${getRiskSurfaceClasses(
          draft.riskLevel
        )}`}
      >
        {draft.riskLevel === 'high_risk' ? (
          <ShieldAlert className="h-3.5 w-3.5 shrink-0" />
        ) : (
          <Check className="h-3.5 w-3.5 shrink-0" />
        )}
        <span>{formatRiskLabel(draft.riskLevel)}</span>
      </div>

      <div className="mt-3 flex items-center gap-2">
        <button
          type="button"
          onClick={onConfirm}
          disabled={loading}
          className="flex min-h-[44px] flex-1 items-center justify-center gap-1.5 rounded-xl bg-teal-700 px-3 py-2 text-xs font-semibold text-white transition-colors hover:bg-teal-800 active:scale-[0.98] disabled:opacity-50"
        >
          <Check className="h-4 w-4" />
          Confirm & Save
        </button>
        <button
          type="button"
          onClick={onDiscard}
          disabled={loading}
          className="flex min-h-[44px] items-center justify-center gap-1 rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50 active:scale-[0.98] disabled:opacity-50"
        >
          <RotateCcw className="h-3.5 w-3.5" />
          Undo
        </button>
      </div>
    </div>
  );
}

function SavedVisitSummaryCard({
  visit,
  loading,
  onUndo,
}: {
  visit: SavedVisitRecord;
  loading: boolean;
  onUndo: () => void;
}) {
  return (
    <div className="mt-2.5 rounded-xl border border-teal-200 bg-teal-50/60 p-3 text-xs text-slate-800">
      <div className="flex items-center justify-between gap-2">
        <span className="font-display font-semibold text-teal-900">
          Saved · {visit.patientName}
        </span>
        <span className="font-mono-tabular text-[11px] text-teal-700">
          {visit.visitId}
        </span>
      </div>
      <p className="mt-1 text-slate-700">
        {visit.stageMonths} mo. {visit.stageType === 'pregnant' ? 'Pregnant' : 'Baby'} · BP{' '}
        <span className="font-mono-tabular font-semibold">
          {visit.bpSystolic}/{visit.bpDiastolic}
        </span>{' '}
        · Follow-up {visit.nextFollowupDate}
      </p>
      {visit.approvalStatus === 'pending' && (
        <p className="mt-1.5 font-medium text-rose-700">
          Referral sent for Supervisor / ANM approval
        </p>
      )}
      <button
        type="button"
        onClick={onUndo}
        disabled={loading}
        className="mt-2 inline-flex min-h-[36px] items-center gap-1 text-xs font-medium text-slate-600 underline underline-offset-2 hover:text-slate-900"
      >
        <RotateCcw className="h-3 w-3" />
        Undo this entry
      </button>
    </div>
  );
}

export function VisitChat({
  messages,
  loading,
  error,
  selectedPatient,
  onClearSelectedPatient,
  onSendMessage,
  onConfirmDraft,
  onUndoLast,
  onRetryLast,
  retryLabel = 'Retry',
  onSelectCandidate,
  speakingMessageId,
  ttsLoadingId,
  onToggleSpeak,
}: VisitChatProps) {
  const [input, setInput] = useState('');
  const [isRecording, setIsRecording] = useState(false);
  const [isTranscribing, setIsTranscribing] = useState(false);
  const [recordingSeconds, setRecordingSeconds] = useState(0);
  const [voiceStatus, setVoiceStatus] = useState<string | null>(null);

  const isHoldingRef = useRef(false);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const audioChunksRef = useRef<BlobPart[]>([]);
  const recordStartTimeRef = useRef<number>(0);
  const timerIntervalRef = useRef<number | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);

  const stopStreamTracks = () => {
    if (mediaStreamRef.current) {
      mediaStreamRef.current.getTracks().forEach((track) => track.stop());
      mediaStreamRef.current = null;
    }
  };

  const clearRecordTimer = () => {
    if (timerIntervalRef.current !== null) {
      window.clearInterval(timerIntervalRef.current);
      timerIntervalRef.current = null;
    }
  };

  useEffect(() => {
    return () => {
      clearRecordTimer();
      stopStreamTracks();
    };
  }, []);

  useEffect(() => {
    scrollRef.current?.scrollTo({
      top: scrollRef.current.scrollHeight,
      behavior: 'smooth',
    });
  }, [messages, loading, isTranscribing]);

  const handleSubmit = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    const trimmed = input.trim();
    if (!trimmed || loading || isTranscribing) return;
    const pendingText = trimmed;
    setInput('');
    try {
      await onSendMessage(pendingText);
    } catch {
      // Keep user's text in buffer if send fails
      setInput(pendingText);
    }
  };

  const startHoldRecording = async (e: React.PointerEvent<HTMLButtonElement>) => {
    e.preventDefault();
    if (loading || isTranscribing || isHoldingRef.current) return;

    if (
      typeof navigator === 'undefined' ||
      !navigator.mediaDevices ||
      !navigator.mediaDevices.getUserMedia ||
      typeof MediaRecorder === 'undefined'
    ) {
      setVoiceStatus('Audio recording is not supported in this browser. Please type below.');
      return;
    }

    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // Ignore if pointer capture is unsupported
    }

    isHoldingRef.current = true;
    setVoiceStatus(null);

    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });

      // User released the button while permission prompt was open
      if (!isHoldingRef.current) {
        stream.getTracks().forEach((track) => track.stop());
        setVoiceStatus('Mic ready — keep the mic button pressed while speaking.');
        return;
      }

      mediaStreamRef.current = stream;

      const preferredTypes = [
        'audio/webm;codecs=opus',
        'audio/webm',
        'audio/mp4',
        'audio/ogg',
      ];
      const chosenMime =
        preferredTypes.find((t) => MediaRecorder.isTypeSupported(t)) || '';

      const recorder = chosenMime
        ? new MediaRecorder(stream, { mimeType: chosenMime })
        : new MediaRecorder(stream);

      audioChunksRef.current = [];
      recordStartTimeRef.current = Date.now();

      recorder.ondataavailable = (ev: BlobEvent) => {
        if (ev.data && ev.data.size > 0) {
          audioChunksRef.current.push(ev.data);
        }
      };

      recorder.onstop = async () => {
        clearRecordTimer();
        stopStreamTracks();
        setIsRecording(false);

        const elapsedMs = Date.now() - recordStartTimeRef.current;
        const rawMimeType = recorder.mimeType || chosenMime || 'audio/webm';
        const normalizedMime = rawMimeType.split(';')[0].trim() || 'audio/webm';
        const audioBlob = new Blob(audioChunksRef.current, { type: normalizedMime });
        audioChunksRef.current = [];

        if (elapsedMs < 300 || audioBlob.size < 400) {
          setVoiceStatus('Hold the mic button while talking, then release to send.');
          return;
        }

        setIsTranscribing(true);
        const controller = new AbortController();
        const abortTimer = window.setTimeout(() => controller.abort(), 25000);
        let transcribedText = '';

        try {
          const audioBase64 = await blobToBase64(audioBlob);
          const res = await fetch('/api/visit/transcribe', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              audioBase64,
              mimeType: normalizedMime,
            }),
            signal: controller.signal,
          });
          const data = await res.json();
          if (!res.ok || typeof data.transcript !== 'string' || !data.transcript.trim()) {
            throw new Error(data.error || 'Could not understand speech. Please try again.');
          }
          transcribedText = data.transcript.trim();
        } catch (err) {
          const isTimeout = err instanceof DOMException && err.name === 'AbortError';
          setVoiceStatus(
            isTimeout
              ? 'Voice transcription timed out. Please try a shorter recording or type below.'
              : err instanceof Error
                ? err.message
                : 'Transcription failed. Please try again.'
          );
          return;
        } finally {
          window.clearTimeout(abortTimer);
          setIsTranscribing(false);
        }

        if (transcribedText) {
          try {
            await onSendMessage(transcribedText);
          } catch {
            setInput(transcribedText);
          }
        }
      };

      mediaRecorderRef.current = recorder;
      recorder.start(250);
      setIsRecording(true);
      setRecordingSeconds(0);

      clearRecordTimer();
      timerIntervalRef.current = window.setInterval(() => {
        setRecordingSeconds(Math.floor((Date.now() - recordStartTimeRef.current) / 1000));
      }, 250);

      const handleGlobalRelease = () => {
        window.removeEventListener('pointerup', handleGlobalRelease);
        window.removeEventListener('blur', handleGlobalRelease);
        stopHoldRecording();
      };
      window.addEventListener('pointerup', handleGlobalRelease);
      window.addEventListener('blur', handleGlobalRelease);
    } catch {
      isHoldingRef.current = false;
      setIsRecording(false);
      stopStreamTracks();
      setVoiceStatus('Microphone access denied. Please allow mic permission or type below.');
    }
  };

  const stopHoldRecording = () => {
    if (!isHoldingRef.current) return;
    isHoldingRef.current = false;

    const recorder = mediaRecorderRef.current;
    if (recorder && recorder.state === 'recording') {
      recorder.stop();
    } else {
      clearRecordTimer();
      stopStreamTracks();
      setIsRecording(false);
    }
  };

  return (
    <div className="flex h-full flex-col bg-[#F7F8FA]">
      {selectedPatient && (
        <div className="flex items-center justify-between gap-2 border-b border-teal-200 bg-teal-50 px-3.5 py-2 text-xs">
          <div className="min-w-0">
            <span className="font-semibold text-teal-900">{selectedPatient.name}</span>
            <span className="text-teal-700">
              {' '}
              · {selectedPatient.village} · w/o {selectedPatient.husbandName}
            </span>
          </div>
          <button
            type="button"
            onClick={onClearSelectedPatient}
            aria-label="Clear selected patient"
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-teal-800 hover:bg-teal-100"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      )}

      <div ref={scrollRef} className="flex-1 space-y-3 overflow-y-auto px-3.5 py-3.5">
        {messages.map((msg) => (
          <div
            key={msg.id}
            className={`flex flex-col ${
              msg.role === 'user' ? 'items-end' : 'items-start'
            }`}
          >
            <div
              className={`max-w-[88%] rounded-2xl px-3.5 py-2.5 text-sm leading-relaxed ${
                msg.role === 'user'
                  ? 'bg-teal-700 text-white'
                  : 'border border-slate-200 bg-white text-slate-900'
              }`}
            >
              <p className="whitespace-pre-wrap">{msg.text}</p>

              {msg.candidates && msg.candidates.length > 1 && (
                <div className="mt-2.5 space-y-1.5">
                  {msg.candidates.map((cand) => (
                    <button
                      key={cand.id}
                      type="button"
                      onClick={() => void onSelectCandidate(cand)}
                      className="flex min-h-[44px] w-full items-center justify-between gap-2 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-left text-xs transition-colors hover:border-teal-500 hover:bg-teal-50"
                    >
                      <div>
                        <span className="block font-semibold text-slate-900">
                          {cand.name} ({cand.age}y)
                        </span>
                        <span className="text-slate-600">
                          {cand.village} · w/o {cand.husbandName}
                        </span>
                      </div>
                      <UserCheck className="h-4 w-4 shrink-0 text-teal-700" />
                    </button>
                  ))}
                </div>
              )}

              {msg.stagedDraft && (
                <StagedDraftCard
                  draft={msg.stagedDraft}
                  loading={loading}
                  onConfirm={() => void onConfirmDraft()}
                  onDiscard={() => void onUndoLast()}
                />
              )}

              {msg.savedVisit && (
                <SavedVisitSummaryCard
                  visit={msg.savedVisit}
                  loading={loading}
                  onUndo={() => void onUndoLast()}
                />
              )}
            </div>

            <div className="mt-1 flex items-center gap-2 px-1 text-[11px] text-slate-400">
              <span className="font-mono-tabular">{msg.timestamp}</span>
              {typeof msg.totalLatencyMs === 'number' && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="font-mono-tabular">{msg.totalLatencyMs} ms</span>
                </>
              )}
              {msg.role === 'assistant' && (
                <>
                  <span aria-hidden="true">·</span>
                  <button
                    type="button"
                    onClick={() => onToggleSpeak(msg.id, msg.text)}
                    disabled={ttsLoadingId === msg.id}
                    className="inline-flex min-h-[28px] items-center gap-1 font-medium text-teal-700 hover:text-teal-900 disabled:opacity-50"
                  >
                    {speakingMessageId === msg.id ? (
                      <>
                        <Square className="h-3 w-3 fill-current" />
                        <span>Stop</span>
                      </>
                    ) : ttsLoadingId === msg.id ? (
                      <span>Loading voice...</span>
                    ) : (
                      <>
                        <Volume2 className="h-3.5 w-3.5" />
                        <span>Listen</span>
                      </>
                    )}
                  </button>
                </>
              )}
            </div>
          </div>
        ))}

        {(isTranscribing || loading) && (
          <div className="flex items-start">
            <div className="rounded-2xl border border-slate-200 bg-white px-3.5 py-2.5 text-xs text-slate-500">
              {isTranscribing
                ? 'Transcribing your voice...'
                : 'Checking beneficiary & ASHA guidelines...'}
            </div>
          </div>
        )}
      </div>

      {error && (
        <div
          role="alert"
          className="mx-3 mb-2 flex items-center justify-between gap-2 rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-800"
        >
          <div className="flex items-center gap-2">
            <AlertTriangle className="h-4 w-4 shrink-0" />
            <span>{error}</span>
          </div>
          <button
            type="button"
            onClick={onRetryLast}
            className="shrink-0 font-semibold underline underline-offset-2"
          >
            {retryLabel}
          </button>
        </div>
      )}

      {isRecording && (
        <div className="mx-3 mb-2 flex items-center justify-between rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-medium text-rose-800">
          <span>Recording... Release mic button to send</span>
          <span className="font-mono-tabular font-semibold">
            {formatDuration(recordingSeconds)}
          </span>
        </div>
      )}

      {voiceStatus && !isRecording && (
        <div className="mx-3 mb-2 rounded-xl border border-amber-200 bg-amber-50 px-3 py-1.5 text-xs text-amber-800">
          {voiceStatus}
        </div>
      )}

      {/* Quick sample ASHA phrases */}
      <div className="border-t border-slate-200 bg-white px-3 pt-2">
        <div className="flex gap-1.5 overflow-x-auto pb-2 no-scrollbar">
          {QUICK_PHRASES.map((phrase) => (
            <button
              key={phrase}
              type="button"
              disabled={loading || isTranscribing || isRecording}
              onClick={() => void onSendMessage(phrase)}
              className="shrink-0 whitespace-nowrap rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs font-medium text-slate-700 transition-colors hover:border-teal-600 hover:bg-teal-50 hover:text-teal-900 disabled:opacity-50"
            >
              {phrase}
            </button>
          ))}
        </div>

        {/* Thumb-zone Composer + Push-to-Talk Mic */}
        <form onSubmit={handleSubmit} className="flex items-center gap-2 pb-2.5">
          <button
            type="button"
            onPointerDown={startHoldRecording}
            onPointerUp={stopHoldRecording}
            onPointerCancel={stopHoldRecording}
            onContextMenu={(e) => e.preventDefault()}
            disabled={loading || isTranscribing}
            aria-label="Hold to record voice, release to process"
            title="Hold to speak, release to send"
            className={`flex h-11 min-w-[44px] shrink-0 touch-none select-none items-center justify-center gap-1.5 rounded-xl px-3 text-xs font-semibold transition-transform active:scale-[0.96] disabled:opacity-50 ${
              isRecording
                ? 'bg-rose-600 text-white'
                : 'bg-teal-700 text-white hover:bg-teal-800'
            }`}
          >
            <Mic className="h-4 w-4 shrink-0" />
            <span className="whitespace-nowrap">
              {isRecording ? 'Release' : 'Hold'}
            </span>
          </button>

          <input
            type="text"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            disabled={isRecording}
            placeholder={
              isRecording
                ? 'Listening while held...'
                : isTranscribing
                  ? 'Processing speech...'
                  : 'Hold mic or type visit...'
            }
            className="h-11 min-w-0 flex-1 rounded-xl border border-slate-200 bg-slate-50 px-3 text-sm text-slate-900 placeholder:text-slate-400 focus:border-teal-600 focus:bg-white focus:outline-none disabled:opacity-70"
          />

          <button
            type="submit"
            disabled={loading || isTranscribing || isRecording || !input.trim()}
            aria-label="Send visit message"
            className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-slate-900 text-white transition-colors hover:bg-slate-800 disabled:opacity-40"
          >
            <Send className="h-4 w-4" />
          </button>
        </form>
      </div>
    </div>
  );
}
