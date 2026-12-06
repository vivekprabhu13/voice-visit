import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { onAuthStateChanged, signInWithPopup, signOut, type User } from 'firebase/auth';
import {
  AlertTriangle,
  LogIn,
  LogOut,
  MessageSquare,
  RefreshCw,
  ShieldCheck,
  Users,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { PatientRoster } from './components/PatientRoster.tsx';
import { SupervisorPanel } from './components/SupervisorPanel.tsx';
import { VisitChat } from './components/VisitChat.tsx';
import { ASHA_DUTY_REFERENCE, type AshaDutyItem } from './data/ashaGuidelines.ts';
import { auth, googleProvider, testConnection } from './lib/firebase.ts';
import { formatUserFriendlyFirestoreError } from './lib/firestoreErrors.ts';
import {
  ensureUserWorkspace,
  persistActionLogs,
  persistCommittedVisit,
  persistSupervisorDecision,
  persistUndoSavedVisit,
  resetWorkspaceDemo,
  subscribeWorkspaceData,
} from './lib/firestoreStore.ts';
import type {
  ActionLogEntry,
  ChatMessage,
  PatientRecord,
  SavedVisitRecord,
} from './types/visit.ts';

type MobileTab = 'visit' | 'patients' | 'supervisor';

function timeNow(): string {
  return new Date().toLocaleTimeString('en-IN', {
    hour12: false,
    hour: '2-digit',
    minute: '2-digit',
  });
}

function createInitialMessages(): ChatMessage[] {
  return [
    {
      id: 'welcome-1',
      role: 'assistant',
      text: 'Namaste! Say or type the woman patient name, pregnancy/baby months, BP, and comments (e.g., "Lakshmi, saat mahine, BP 130 by 90, iron ki goli di hai").',
      timestamp: timeNow(),
    },
  ];
}

export default function App() {
  const sessionIdRef = useRef<string>(
    typeof crypto !== 'undefined' && 'randomUUID' in crypto
      ? crypto.randomUUID()
      : `session-${Date.now()}`
  );

  const [authReady, setAuthReady] = useState(false);
  const [user, setUser] = useState<User | null>(null);
  const [workspaceReady, setWorkspaceReady] = useState(false);
  const [authBusy, setAuthBusy] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);

  const [activeTab, setActiveTab] = useState<MobileTab>('visit');
  const [voiceReadback, setVoiceReadback] = useState(true);
  const [patients, setPatients] = useState<PatientRecord[]>([]);
  const [visits, setVisits] = useState<SavedVisitRecord[]>([]);
  const [actionLogs, setActionLogs] = useState<ActionLogEntry[]>([]);
  const [ashaDuties] = useState<AshaDutyItem[]>(ASHA_DUTY_REFERENCE);

  const [messages, setMessages] = useState<ChatMessage[]>(createInitialMessages);
  const [selectedPatient, setSelectedPatient] = useState<PatientRecord | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [lastFailedMessage, setLastFailedMessage] = useState<string | null>(null);
  const [hasPendingSaveRetry, setHasPendingSaveRetry] = useState(false);
  const [busyVisitId, setBusyVisitId] = useState<string | null>(null);
  const [speakingMessageId, setSpeakingMessageId] = useState<string | null>(null);
  const [ttsLoadingId, setTtsLoadingId] = useState<string | null>(null);

  const audioRef = useRef<HTMLAudioElement | null>(null);
  const audioCacheRef = useRef<Map<string, string>>(new Map());
  const pendingSaveRetryRef = useRef<(() => Promise<void>) | null>(null);

  const stopAudio = useCallback(() => {
    if (audioRef.current) {
      audioRef.current.pause();
      audioRef.current.currentTime = 0;
      audioRef.current = null;
    }
    setSpeakingMessageId(null);
  }, []);

  const playMessageAudio = useCallback(
    async (messageId: string, text: string, forcePlay = false) => {
      if (!forcePlay && !voiceReadback) {
        return;
      }

      if (speakingMessageId === messageId && forcePlay) {
        stopAudio();
        return;
      }

      stopAudio();
      setTtsLoadingId(messageId);

      try {
        let base64 = audioCacheRef.current.get(messageId);
        if (!base64) {
          const res = await fetch('/api/visit/tts', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ text, voice: 'Kore' }),
          });
          const data = await res.json();
          if (!res.ok || typeof data.audioBase64 !== 'string') {
            throw new Error(data.error || 'Voice playback unavailable.');
          }
          const fetchedAudio: string = data.audioBase64;
          base64 = fetchedAudio;
          audioCacheRef.current.set(messageId, fetchedAudio);
        }

        const audio = new Audio(`data:audio/wav;base64,${base64}`);
        audioRef.current = audio;
        setSpeakingMessageId(messageId);
        audio.onended = () => {
          if (audioRef.current === audio) {
            audioRef.current = null;
            setSpeakingMessageId(null);
          }
        };
        audio.onerror = () => {
          if (audioRef.current === audio) {
            audioRef.current = null;
            setSpeakingMessageId(null);
          }
        };
        await audio.play();
      } catch (err) {
        setSpeakingMessageId(null);
        if (forcePlay) {
          setError(err instanceof Error ? err.message : 'Could not play voice audio.');
        }
      } finally {
        setTtsLoadingId((prev) => (prev === messageId ? null : prev));
      }
    },
    [speakingMessageId, stopAudio, voiceReadback]
  );

  useEffect(() => {
    void testConnection();
    const unsubAuth = onAuthStateChanged(auth, (firebaseUser) => {
      setUser(firebaseUser);
      setAuthReady(true);
      if (!firebaseUser) {
        setWorkspaceReady(false);
        setPatients([]);
        setVisits([]);
        setActionLogs([]);
      }
    });
    return () => {
      unsubAuth();
      stopAudio();
    };
  }, [stopAudio]);

  useEffect(() => {
    if (!authReady || !user) return;
    let active = true;
    let unsubscribeData: (() => void) | undefined;

    setWorkspaceReady(false);
    setError(null);

    ensureUserWorkspace(user)
      .then(() => {
        if (!active) return;
        unsubscribeData = subscribeWorkspaceData(user.uid, {
          onPatients: (list) => {
            if (active) setPatients(list);
          },
          onVisits: (list) => {
            if (active) setVisits(list);
          },
          onActionLogs: (list) => {
            if (active) setActionLogs(list);
          },
          onError: (err) => {
            if (active) {
              setError(formatUserFriendlyFirestoreError(err));
            }
          },
        });
        setWorkspaceReady(true);
      })
      .catch((err) => {
        if (active) {
          setError(formatUserFriendlyFirestoreError(err));
          setWorkspaceReady(true);
        }
      });

    return () => {
      active = false;
      if (unsubscribeData) unsubscribeData();
    };
  }, [authReady, user]);

  const handleGoogleSignIn = async () => {
    setAuthBusy(true);
    setAuthError(null);
    try {
      await signInWithPopup(auth, googleProvider);
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Could not sign in with Google.');
    } finally {
      setAuthBusy(false);
    }
  };

  const handleSignOut = async () => {
    stopAudio();
    setSelectedPatient(null);
    setMessages(createInitialMessages());
    pendingSaveRetryRef.current = null;
    setHasPendingSaveRetry(false);
    setError(null);
    await signOut(auth);
  };

  const pendingApprovalsCount = useMemo(
    () => visits.filter((v) => v.approvalStatus === 'pending').length,
    [visits]
  );

  const runFirestoreSaveWithRetry = useCallback(
    async (saveFn: () => Promise<void>) => {
      try {
        await saveFn();
        pendingSaveRetryRef.current = null;
        setHasPendingSaveRetry(false);
        setError(null);
      } catch (err) {
        pendingSaveRetryRef.current = saveFn;
        setHasPendingSaveRetry(true);
        setError(formatUserFriendlyFirestoreError(err));
        throw err;
      }
    },
    []
  );

  const handleSendMessage = async (text: string, overridePatientId?: string) => {
    if (!user) return;
    const userMsg: ChatMessage = {
      id: `user-${Date.now()}`,
      role: 'user',
      text,
      timestamp: timeNow(),
    };

    setMessages((prev) => [...prev, userMsg]);
    setLoading(true);
    setError(null);
    setLastFailedMessage(null);
    pendingSaveRetryRef.current = null;
    setHasPendingSaveRetry(false);

    try {
      const res = await fetch('/api/visit/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          message: text,
          sessionId: sessionIdRef.current,
          selectedPatientId: overridePatientId ?? selectedPatient?.id,
          patients,
        }),
      });

      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Failed to reach VoiceVisit agent.');
      }

      const turnLogs: ActionLogEntry[] = Array.isArray(data.actionLogs) ? data.actionLogs : [];

      const assistantMsg: ChatMessage = {
        id: `asst-${Date.now()}`,
        role: 'assistant',
        text: data.reply,
        timestamp: timeNow(),
        stagedDraft: data.stagedDraft ?? undefined,
        savedVisit: data.savedVisit ?? undefined,
        candidates: Array.isArray(data.candidates) ? data.candidates : undefined,
        actionLogs: turnLogs.length > 0 ? turnLogs : undefined,
        totalLatencyMs: typeof data.totalLatencyMs === 'number' ? data.totalLatencyMs : undefined,
      };

      // Persist confirmed visits or undone visits atomically to Cloud Firestore before finalizing UI state
      if (data.savedVisit && data.updatedPatient) {
        const committedVisit: SavedVisitRecord = data.savedVisit;
        const committedPatient: PatientRecord = data.updatedPatient;
        await runFirestoreSaveWithRetry(async () => {
          await persistCommittedVisit(user.uid, committedVisit, committedPatient, turnLogs);
          setSelectedPatient(null);
          setMessages((prev) => [...prev, assistantMsg]);
          void playMessageAudio(assistantMsg.id, data.reply);
        });
      } else if (data.undoneVisit && typeof data.undoneVisit.visitId === 'string') {
        const undoneId: string = data.undoneVisit.visitId;
        const prevPatient: PatientRecord | null = data.undoneVisit.previousPatient ?? null;
        await runFirestoreSaveWithRetry(async () => {
          await persistUndoSavedVisit(user.uid, undoneId, prevPatient, turnLogs);
          setMessages((prev) => [...prev, assistantMsg]);
          void playMessageAudio(assistantMsg.id, data.reply);
        });
      } else {
        if (turnLogs.length > 0) {
          try {
            await persistActionLogs(user.uid, turnLogs);
          } catch (logErr) {
            setError(formatUserFriendlyFirestoreError(logErr));
          }
        }
        setMessages((prev) => [...prev, assistantMsg]);
        void playMessageAudio(assistantMsg.id, data.reply);
      }
    } catch (err) {
      if (pendingSaveRetryRef.current) {
        // Save failed after Gemini generated response — preserve draft & show Retry Save without losing state
        setLoading(false);
        return;
      }
      const errMsg = err instanceof Error ? err.message : 'Network error. Please retry.';
      setError(errMsg);
      setLastFailedMessage(text);
      // Remove optimistic message so Retry re-sends cleanly without duplicate
      setMessages((prev) => prev.filter((m) => m.id !== userMsg.id));
      throw err;
    } finally {
      setLoading(false);
    }
  };

  const handleConfirmDraft = async () => {
    if (loading || !user) return;
    setLoading(true);
    setError(null);
    try {
      const res = await fetch('/api/visit/confirm', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionId: sessionIdRef.current, patients }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Could not confirm visit.');
      }

      const committedVisit: SavedVisitRecord = data.savedVisit;
      const committedPatient: PatientRecord = data.updatedPatient;
      const logs: ActionLogEntry[] = Array.isArray(data.logs) ? data.logs : [];

      await runFirestoreSaveWithRetry(async () => {
        await persistCommittedVisit(user.uid, committedVisit, committedPatient, logs);
        setSelectedPatient(null);
        const reply =
          committedVisit.approvalStatus === 'pending'
            ? `Visit saved for ${committedVisit.patientName}. High-risk referral sent for Supervisor approval.`
            : `Visit saved for ${committedVisit.patientName}. Next follow-up on ${committedVisit.nextFollowupDate}.`;

        const assistantId = `asst-${Date.now()}`;
        setMessages((prev) => [
          ...prev,
          {
            id: assistantId,
            role: 'assistant',
            text: reply,
            timestamp: timeNow(),
            savedVisit: committedVisit,
          },
        ]);
        void playMessageAudio(assistantId, reply);
      });
    } catch (err) {
      if (!pendingSaveRetryRef.current) {
        setError(err instanceof Error ? err.message : 'Failed to confirm visit.');
      }
    } finally {
      setLoading(false);
    }
  };

  const handleUndoLast = async () => {
    if (loading || !user) return;
    setLoading(true);
    setError(null);
    try {
      const res = await fetch('/api/visit/undo', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionId: sessionIdRef.current }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Nothing to undo.');
      }

      const logList: ActionLogEntry[] = data.log ? [data.log] : [];
      if (data.type === 'saved_visit' && typeof data.undoneVisitId === 'string') {
        const undoneVisitId: string = data.undoneVisitId;
        const previousPatient: PatientRecord | null = data.previousPatient ?? null;
        await runFirestoreSaveWithRetry(() =>
          persistUndoSavedVisit(user.uid, undoneVisitId, previousPatient, logList)
        );
      } else if (logList.length > 0) {
        await runFirestoreSaveWithRetry(() => persistActionLogs(user.uid, logList));
      }

      const reply = data.message || 'Last entry undone.';
      const assistantId = `asst-${Date.now()}`;
      setMessages((prev) => [
        ...prev,
        {
          id: assistantId,
          role: 'assistant',
          text: reply,
          timestamp: timeNow(),
        },
      ]);
      void playMessageAudio(assistantId, reply);
    } catch (err) {
      if (!pendingSaveRetryRef.current) {
        setError(err instanceof Error ? err.message : 'Undo failed.');
      }
    } finally {
      setLoading(false);
    }
  };

  const handleRetryAction = async () => {
    if (pendingSaveRetryRef.current) {
      setLoading(true);
      try {
        await runFirestoreSaveWithRetry(pendingSaveRetryRef.current);
      } catch {
        // Error state remains visible with Retry Save
      } finally {
        setLoading(false);
      }
      return;
    }
    if (lastFailedMessage) {
      void handleSendMessage(lastFailedMessage);
    }
  };

  const handleSelectCandidate = async (candidate: PatientRecord) => {
    setSelectedPatient(candidate);
    await handleSendMessage(
      `${candidate.name}, ${candidate.village}, w/o ${candidate.husbandName}`,
      candidate.id
    );
  };

  const resetServerSession = useCallback(async (patientId: string | null) => {
    try {
      await fetch('/api/visit/start', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sessionId: sessionIdRef.current,
          patientId,
        }),
      });
    } catch {
      // Ignore network hiccup; chat endpoint also resets on selectedPatientId switch
    }
  }, []);

  const handleStartVisitForPatient = (patient: PatientRecord) => {
    stopAudio();
    setError(null);
    setLastFailedMessage(null);
    pendingSaveRetryRef.current = null;
    setHasPendingSaveRetry(false);
    setSelectedPatient(patient);
    setMessages([
      {
        id: `visit-start-${patient.id}-${Date.now()}`,
        role: 'assistant',
        text: `Starting visit for ${patient.name} (${patient.age}y, ${patient.village}, w/o ${patient.husbandName}). Last recorded: ${patient.stageMonths} mo. ${
          patient.stageType === 'pregnant' ? 'Pregnant' : 'Baby'
        }, BP ${patient.lastBpSystolic}/${patient.lastBpDiastolic}. Speak or type today's BP, months, and comments.`,
        timestamp: timeNow(),
      },
    ]);
    setActiveTab('visit');
    void resetServerSession(patient.id);
  };

  const handleSupervisorDecision = async (
    visitId: string,
    decision: 'approved' | 'rejected'
  ) => {
    if (!user) return;
    const visit = visits.find((v) => v.visitId === visitId);
    if (!visit) return;
    setBusyVisitId(visitId);
    setError(null);
    try {
      await runFirestoreSaveWithRetry(() =>
        persistSupervisorDecision(user.uid, visitId, visit.patientName, decision)
      );
    } catch {
      // Error surfaced cleanly via error state + Retry Save
    } finally {
      setBusyVisitId(null);
    }
  };

  const handleResetDemo = async () => {
    if (!user) return;
    setLoading(true);
    setError(null);
    try {
      await fetch('/api/demo/reset', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionId: sessionIdRef.current }),
      });
      await runFirestoreSaveWithRetry(() =>
        resetWorkspaceDemo(user.uid, patients, visits, actionLogs)
      );
      setSelectedPatient(null);
      setMessages(createInitialMessages());
    } catch {
      // Error surfaced cleanly via error state
    } finally {
      setLoading(false);
    }
  };

  if (!authReady) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[#E9EDF2] p-4">
        <div className="rounded-2xl border border-slate-200 bg-white px-6 py-5 text-sm text-slate-600 shadow-sm">
          Connecting to VoiceVisit & Cloud Firestore...
        </div>
      </div>
    );
  }

  if (!user) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[#E9EDF2] p-4">
        <main className="w-full max-w-[396px] rounded-[28px] border border-slate-300 bg-white p-6 shadow-xl">
          <div className="border-b border-slate-100 pb-4">
            <h1 className="font-display text-xl font-bold tracking-tight text-slate-900">
              VoiceVisit
            </h1>
            <p className="mt-1 text-sm text-slate-600">
              ASHA Field Companion · Cloud Firestore Sync
            </p>
          </div>

          <p className="mt-4 text-sm leading-relaxed text-slate-700">
            Sign in with your Google account to sync woman patient registries, Hinglish voice visit records, and high-risk referral approvals directly to Cloud Firestore.
          </p>

          {authError && (
            <div
              role="alert"
              className="mt-4 flex items-center gap-2 rounded-xl border border-rose-200 bg-rose-50 px-3 py-2.5 text-xs text-rose-800"
            >
              <AlertTriangle className="h-4 w-4 shrink-0" />
              <span>{authError}</span>
            </div>
          )}

          <button
            type="button"
            disabled={authBusy}
            onClick={() => void handleGoogleSignIn()}
            className="mt-5 flex min-h-[48px] w-full items-center justify-center gap-2 rounded-xl bg-teal-700 px-4 py-3 text-sm font-semibold text-white transition-colors hover:bg-teal-800 active:scale-[0.98] disabled:opacity-50"
          >
            <LogIn className="h-4 w-4" />
            {authBusy ? 'Signing in...' : 'Sign in with Google'}
          </button>
        </main>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-[#E9EDF2] text-slate-900">
      <div className="mx-auto flex min-h-screen max-w-6xl flex-col lg:flex-row lg:items-start lg:gap-8 lg:px-6 lg:py-6">
        {/* Mobile App Viewport (Full screen on mobile <1024px; 396px mobile resolution frame on desktop) */}
        <main className="flex h-[100dvh] w-full flex-col overflow-hidden bg-white lg:h-[780px] lg:w-[396px] lg:shrink-0 lg:rounded-[28px] lg:border lg:border-slate-300 lg:shadow-xl">
          {/* Compact Mobile Header (52px) */}
          <header className="flex h-[52px] shrink-0 items-center justify-between border-b border-slate-200 bg-white px-4">
            <div className="min-w-0">
              <h1 className="font-display truncate text-base font-bold tracking-tight text-slate-900">
                VoiceVisit
              </h1>
            </div>

            <div className="flex items-center gap-0.5">
              <button
                type="button"
                onClick={() => {
                  setVoiceReadback((prev) => {
                    if (prev) stopAudio();
                    return !prev;
                  });
                }}
                aria-label={voiceReadback ? 'Mute voice read-back' : 'Enable voice read-back'}
                title={voiceReadback ? 'Natural Voice Read-back ON' : 'Voice Read-back OFF'}
                className={`flex h-11 w-11 items-center justify-center rounded-xl transition-colors ${
                  voiceReadback
                    ? 'bg-teal-50 text-teal-800'
                    : 'text-slate-500 hover:bg-slate-100'
                }`}
              >
                {voiceReadback ? <Volume2 className="h-4 w-4" /> : <VolumeX className="h-4 w-4" />}
              </button>
              <button
                type="button"
                onClick={() => void handleResetDemo()}
                disabled={loading || !workspaceReady}
                aria-label="Reset session"
                title="Reset demo data"
                className="flex h-11 w-11 items-center justify-center rounded-xl text-slate-500 transition-colors hover:bg-slate-100 disabled:opacity-40"
              >
                <RefreshCw className="h-4 w-4" />
              </button>
              <button
                type="button"
                onClick={() => void handleSignOut()}
                aria-label="Sign out"
                title={`Signed in as ${user.displayName || user.email || 'ASHA Worker'} — Sign out`}
                className="flex h-11 w-11 items-center justify-center rounded-xl text-slate-500 transition-colors hover:bg-slate-100"
              >
                <LogOut className="h-4 w-4" />
              </button>
            </div>
          </header>

          {/* Active Mobile Screen Content */}
          <div className="min-h-0 flex-1 overflow-hidden">
            {!workspaceReady ? (
              <div className="flex h-full items-center justify-center bg-[#F7F8FA] p-6 text-center text-sm text-slate-500">
                Syncing patient registry from Cloud Firestore...
              </div>
            ) : (
              <>
                {activeTab === 'visit' && (
                  <VisitChat
                    messages={messages}
                    loading={loading}
                    error={error}
                    selectedPatient={selectedPatient}
                    onClearSelectedPatient={() => {
                      setSelectedPatient(null);
                      void resetServerSession(null);
                    }}
                    onSendMessage={handleSendMessage}
                    onConfirmDraft={handleConfirmDraft}
                    onUndoLast={handleUndoLast}
                    onRetryLast={() => void handleRetryAction()}
                    retryLabel={hasPendingSaveRetry ? 'Retry Save' : 'Retry'}
                    onSelectCandidate={handleSelectCandidate}
                    speakingMessageId={speakingMessageId}
                    ttsLoadingId={ttsLoadingId}
                    onToggleSpeak={(msgId, msgText) => void playMessageAudio(msgId, msgText, true)}
                  />
                )}

                {activeTab === 'patients' && (
                  <PatientRoster
                    patients={patients}
                    ashaDuties={ashaDuties}
                    onStartVisit={handleStartVisitForPatient}
                  />
                )}

                {activeTab === 'supervisor' && (
                  <div className="h-full overflow-y-auto bg-[#F7F8FA]">
                    {error && (
                      <div
                        role="alert"
                        className="mx-3.5 mt-3.5 flex items-center justify-between gap-2 rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-800"
                      >
                        <div className="flex items-center gap-2">
                          <AlertTriangle className="h-4 w-4 shrink-0" />
                          <span>{error}</span>
                        </div>
                        {hasPendingSaveRetry && (
                          <button
                            type="button"
                            onClick={() => void handleRetryAction()}
                            className="shrink-0 font-semibold underline underline-offset-2"
                          >
                            Retry Save
                          </button>
                        )}
                      </div>
                    )}
                    <SupervisorPanel
                      visits={visits}
                      actionLogs={actionLogs}
                      busyVisitId={busyVisitId}
                      onDecision={handleSupervisorDecision}
                    />
                  </div>
                )}
              </>
            )}
          </div>

          {/* Bottom Tab Bar (56px, thumb-zone) */}
          <nav
            aria-label="Primary mobile navigation"
            className="grid h-14 shrink-0 grid-cols-3 border-t border-slate-200 bg-white pb-safe"
          >
            <button
              type="button"
              onClick={() => setActiveTab('visit')}
              className={`flex flex-col items-center justify-center text-[11px] font-medium transition-colors ${
                activeTab === 'visit' ? 'text-teal-700' : 'text-slate-500 hover:text-slate-800'
              }`}
            >
              <MessageSquare className="h-5 w-5" />
              <span className="mt-0.5">Visit</span>
            </button>

            <button
              type="button"
              onClick={() => setActiveTab('patients')}
              className={`flex flex-col items-center justify-center text-[11px] font-medium transition-colors ${
                activeTab === 'patients' ? 'text-teal-700' : 'text-slate-500 hover:text-slate-800'
              }`}
            >
              <Users className="h-5 w-5" />
              <span className="mt-0.5">Patients ({patients.length})</span>
            </button>

            <button
              type="button"
              onClick={() => setActiveTab('supervisor')}
              className={`relative flex flex-col items-center justify-center text-[11px] font-medium transition-colors ${
                activeTab === 'supervisor'
                  ? 'text-teal-700'
                  : 'text-slate-500 hover:text-slate-800'
              }`}
            >
              <ShieldCheck className="h-5 w-5" />
              <span className="mt-0.5">
                Approvals{pendingApprovalsCount > 0 ? ` (${pendingApprovalsCount})` : ''}
              </span>
            </button>
          </nav>
        </main>

        {/* Desktop Companion Column: Live Supervisor Dashboard & Workflow Visibility */}
        <aside className="hidden min-w-0 flex-1 lg:block">
          <div className="mb-4">
            <h2 className="font-display text-lg font-bold text-slate-900">
              Supervisor Dashboard · Workflow Visibility & Approvals
            </h2>
            <p className="text-sm text-slate-600">
              Real-time tool execution, guideline checks, and high-risk referral approvals synced with Cloud Firestore.
            </p>
          </div>
          {error && (
            <div
              role="alert"
              className="mb-3 flex items-center justify-between gap-2 rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-800"
            >
              <div className="flex items-center gap-2">
                <AlertTriangle className="h-4 w-4 shrink-0" />
                <span>{error}</span>
              </div>
              {hasPendingSaveRetry && (
                <button
                  type="button"
                  onClick={() => void handleRetryAction()}
                  className="shrink-0 font-semibold underline underline-offset-2"
                >
                  Retry Save
                </button>
              )}
            </div>
          )}
          <SupervisorPanel
            visits={visits}
            actionLogs={actionLogs}
            busyVisitId={busyVisitId}
            onDecision={handleSupervisorDecision}
          />
        </aside>
      </div>
    </div>
  );
}
