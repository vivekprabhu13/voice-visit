import type { User } from 'firebase/auth';
import {
  collection,
  doc,
  getDoc,
  limit,
  onSnapshot,
  query,
  serverTimestamp,
  setDoc,
  Timestamp,
  updateDoc,
  where,
  writeBatch,
  type Unsubscribe,
} from 'firebase/firestore';
import { addDaysIso } from '../data/ashaGuidelines.ts';
import { INITIAL_PATIENTS } from '../data/mockPatients.ts';
import type { ActionLogEntry, PatientRecord, SavedVisitRecord } from '../types/visit.ts';
import { db } from './firebase.ts';
import { handleFirestoreError, OperationType } from './firestoreErrors.ts';

// Synchronized verbatim with firebase-blueprint.json and firestore.rules
export const BLUEPRINT_LIMITS = {
  ID_PATTERN: /^[a-zA-Z0-9_-]+$/,
  DATE_PATTERN: /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/,
  DISPLAY_NAME_MAX: 100,
  EMAIL_MAX: 254,
  SHORT_ID_MAX: 32,
  LOG_ID_MAX: 40,
  NAME_MAX: 100,
  VILLAGE_MAX: 80,
  COMMENTS_MAX: 350,
  SUMMARY_MAX: 250,
  TOOL_MAX: 64,
  DUTIES_MAX_ITEMS: 15,
  DUTY_ITEM_MAX: 120,
  NOTES_MAX_ITEMS: 10,
  NOTE_ITEM_MAX: 250,
} as const;

function stripUndefined<T extends Record<string, unknown>>(obj: T): T {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(obj)) {
    if (value === undefined) continue;
    if (Array.isArray(value)) {
      out[key] = value.filter((item) => item !== undefined);
    } else {
      out[key] = value;
    }
  }
  return out as T;
}

function clampString(value: unknown, maxLen: number, fallback = ''): string {
  const str = typeof value === 'string' ? value.trim() : fallback;
  return (str || fallback).slice(0, maxLen);
}

function clampId(value: unknown, maxLen: number, fallback: string): string {
  const raw = clampString(value, maxLen, fallback);
  return BLUEPRINT_LIMITS.ID_PATTERN.test(raw) ? raw : fallback;
}

function clampIsoDate(value: unknown, fallback: string): string {
  const raw = clampString(value, 10, fallback);
  return BLUEPRINT_LIMITS.DATE_PATTERN.test(raw) ? raw : fallback;
}

function clampNumber(value: unknown, min: number, max: number, fallback: number): number {
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.max(min, Math.min(max, Math.round(num)));
}

function sanitizePatientFields(patient: PatientRecord, ownerId: string) {
  const todayIso = new Date().toISOString().slice(0, 10);
  return stripUndefined({
    id: clampId(patient.id, BLUEPRINT_LIMITS.SHORT_ID_MAX, 'PAT-000'),
    ownerId: clampId(ownerId, 128, ownerId),
    name: clampString(patient.name, BLUEPRINT_LIMITS.NAME_MAX, 'Patient'),
    age: clampNumber(patient.age, 12, 65, 25),
    village: clampString(patient.village, BLUEPRINT_LIMITS.VILLAGE_MAX, 'Rampur'),
    husbandName: clampString(patient.husbandName, BLUEPRINT_LIMITS.NAME_MAX, 'Unknown'),
    stageType: patient.stageType === 'baby' ? ('baby' as const) : ('pregnant' as const),
    stageMonths: clampNumber(patient.stageMonths, 0, 24, 6),
    lastBpSystolic: clampNumber(patient.lastBpSystolic, 40, 300, 120),
    lastBpDiastolic: clampNumber(patient.lastBpDiastolic, 20, 200, 80),
    lastVisitDate: clampIsoDate(patient.lastVisitDate, todayIso),
    lastComments: clampString(patient.lastComments, BLUEPRINT_LIMITS.COMMENTS_MAX, 'Routine check'),
  });
}

function sanitizeVisitFields(visit: SavedVisitRecord, ownerId: string) {
  const todayIso = new Date().toISOString().slice(0, 10);
  const duties = (Array.isArray(visit.ashaDutiesCompleted) ? visit.ashaDutiesCompleted : [])
    .filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
    .slice(0, BLUEPRINT_LIMITS.DUTIES_MAX_ITEMS)
    .map((item) => item.trim().slice(0, BLUEPRINT_LIMITS.DUTY_ITEM_MAX));

  const notes = (Array.isArray(visit.guidelineNotes) ? visit.guidelineNotes : [])
    .filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
    .slice(0, BLUEPRINT_LIMITS.NOTES_MAX_ITEMS)
    .map((item) => item.trim().slice(0, BLUEPRINT_LIMITS.NOTE_ITEM_MAX));

  return stripUndefined({
    visitId: clampId(visit.visitId, BLUEPRINT_LIMITS.SHORT_ID_MAX, `VIS-${Date.now()}`),
    ownerId: clampId(ownerId, 128, ownerId),
    patientId: clampId(visit.patientId, BLUEPRINT_LIMITS.SHORT_ID_MAX, 'PAT-101'),
    patientName: clampString(visit.patientName, BLUEPRINT_LIMITS.NAME_MAX, 'Patient'),
    village: clampString(visit.village, BLUEPRINT_LIMITS.VILLAGE_MAX, 'Rampur'),
    husbandName: clampString(visit.husbandName, BLUEPRINT_LIMITS.NAME_MAX, 'Unknown'),
    stageType: visit.stageType === 'baby' ? ('baby' as const) : ('pregnant' as const),
    stageMonths: clampNumber(visit.stageMonths, 0, 24, 6),
    bpSystolic: clampNumber(visit.bpSystolic, 40, 300, 120),
    bpDiastolic: clampNumber(visit.bpDiastolic, 20, 200, 80),
    comments: clampString(visit.comments, BLUEPRINT_LIMITS.COMMENTS_MAX, 'Routine visit logged.'),
    ashaDutiesCompleted: duties,
    riskLevel:
      visit.riskLevel === 'elevated' ||
      visit.riskLevel === 'high_risk' ||
      visit.riskLevel === 'out_of_range'
        ? visit.riskLevel
        : ('normal' as const),
    guidelineNotes: notes,
    nextFollowupDate: clampIsoDate(visit.nextFollowupDate, addDaysIso(14)),
    approvalStatus:
      visit.approvalStatus === 'pending' ||
      visit.approvalStatus === 'approved' ||
      visit.approvalStatus === 'rejected'
        ? visit.approvalStatus
        : ('not_required' as const),
    recordedAt: clampString(visit.recordedAt, 25, '09:00:00'),
    version: clampNumber(visit.version, 1, 50, 1),
  });
}

function sanitizeActionLogFields(log: ActionLogEntry, ownerId: string) {
  return stripUndefined({
    id: clampId(log.id, BLUEPRINT_LIMITS.LOG_ID_MAX, `LOG-${Date.now()}`),
    ownerId: clampId(ownerId, 128, ownerId),
    timestamp: clampString(log.timestamp, 25, '09:00:00'),
    tool: clampString(log.tool, BLUEPRINT_LIMITS.TOOL_MAX, 'record_visit'),
    summary: clampString(log.summary, BLUEPRINT_LIMITS.SUMMARY_MAX, 'Action logged'),
    latencyMs: clampNumber(log.latencyMs, 0, 600000, 0),
    status:
      log.status === 'flagged' || log.status === 'warning' || log.status === 'undone'
        ? log.status
        : ('ok' as const),
  });
}

function getInitialSeedVisit(): SavedVisitRecord {
  return {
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
  };
}

function getInitialSeedLog(): ActionLogEntry {
  return {
    id: 'LOG-1',
    timestamp: '09:15:00',
    tool: 'record_visit',
    summary: 'Pooja Gond (Sonpur) · BP 110/70 · Normal',
    latencyMs: 185,
    status: 'ok',
  };
}

async function seedInitialDemoData(uid: string): Promise<void> {
  // Batch 1: Create the 7 initial patient documents first so visits referencing PAT-106 pass exists() check
  const patientsBatch = writeBatch(db);
  for (const patient of INITIAL_PATIENTS) {
    const cleanPatient = sanitizePatientFields(patient, uid);
    const patientRef = doc(db, 'users', uid, 'patients', cleanPatient.id);
    patientsBatch.set(patientRef, {
      ...cleanPatient,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  }
  try {
    await patientsBatch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `users/${uid}/patients`);
  }

  // Batch 2: Create initial sample visit + initial action log + flip seededDemo sentinel to true
  const seedBatch = writeBatch(db);
  const seedVisit = sanitizeVisitFields(getInitialSeedVisit(), uid);
  seedBatch.set(doc(db, 'users', uid, 'visits', seedVisit.visitId), {
    ...seedVisit,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });

  const seedLog = sanitizeActionLogFields(getInitialSeedLog(), uid);
  seedBatch.set(doc(db, 'users', uid, 'actionLogs', seedLog.id), {
    ...seedLog,
    createdAt: serverTimestamp(),
  });

  seedBatch.update(doc(db, 'users', uid), {
    seededDemo: true,
    updatedAt: serverTimestamp(),
  });

  try {
    await seedBatch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `users/${uid}/visits`);
  }
}

export async function ensureUserWorkspace(user: User): Promise<{ role: 'asha' | 'supervisor' }> {
  const userPath = `users/${user.uid}`;
  const userRef = doc(db, 'users', user.uid);
  const privatePath = `users/${user.uid}/private/info`;
  const privateRef = doc(db, 'users', user.uid, 'private', 'info');

  let userSnap;
  try {
    userSnap = await getDoc(userRef);
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, userPath);
  }

  let role: 'asha' | 'supervisor' =
    user.email === 'vivekprabhu13@gmail.com' ? 'supervisor' : 'asha';
  let seededDemo = false;

  if (!userSnap.exists()) {
    try {
      await setDoc(
        userRef,
        stripUndefined({
          uid: user.uid,
          displayName: clampString(user.displayName, BLUEPRINT_LIMITS.DISPLAY_NAME_MAX, 'ASHA Worker'),
          role,
          seededDemo: false,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        })
      );
    } catch (err) {
      handleFirestoreError(err, OperationType.CREATE, userPath);
    }
  } else {
    const data = userSnap.data();
    role = data.role === 'supervisor' ? 'supervisor' : 'asha';
    seededDemo = data.seededDemo === true;
  }

  // Isolate PII (email) in /users/{uid}/private/info
  try {
    const privateSnap = await getDoc(privateRef);
    const email = clampString(user.email, BLUEPRINT_LIMITS.EMAIL_MAX, 'user@example.com');
    if (!privateSnap.exists()) {
      await setDoc(privateRef, {
        uid: user.uid,
        email,
        updatedAt: serverTimestamp(),
      });
    } else if (privateSnap.data().email !== email) {
      await updateDoc(privateRef, {
        email,
        updatedAt: serverTimestamp(),
      });
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, privatePath);
  }

  if (!seededDemo) {
    await seedInitialDemoData(user.uid);
  }

  return { role };
}

function timestampToMs(val: unknown): number {
  if (val instanceof Timestamp) {
    return val.toMillis();
  }
  return 0;
}

export function subscribeWorkspaceData(
  uid: string,
  callbacks: {
    onPatients: (patients: PatientRecord[]) => void;
    onVisits: (visits: SavedVisitRecord[]) => void;
    onActionLogs: (logs: ActionLogEntry[]) => void;
    onError: (err: unknown) => void;
  }
): Unsubscribe {
  const patientsPath = `users/${uid}/patients`;
  const visitsPath = `users/${uid}/visits`;
  const logsPath = `users/${uid}/actionLogs`;

  const patientsQ = query(
    collection(db, 'users', uid, 'patients'),
    where('ownerId', '==', uid),
    limit(50)
  );
  const visitsQ = query(
    collection(db, 'users', uid, 'visits'),
    where('ownerId', '==', uid),
    limit(50)
  );
  const logsQ = query(
    collection(db, 'users', uid, 'actionLogs'),
    where('ownerId', '==', uid),
    limit(50)
  );

  const unsubPatients = onSnapshot(
    patientsQ,
    (snapshot) => {
      const list: PatientRecord[] = snapshot.docs.map((d) => {
        const data = d.data();
        return {
          id: String(data.id ?? d.id),
          name: String(data.name ?? ''),
          age: Number(data.age ?? 25),
          village: String(data.village ?? ''),
          husbandName: String(data.husbandName ?? ''),
          stageType: data.stageType === 'baby' ? 'baby' : 'pregnant',
          stageMonths: Number(data.stageMonths ?? 0),
          lastBpSystolic: Number(data.lastBpSystolic ?? 120),
          lastBpDiastolic: Number(data.lastBpDiastolic ?? 80),
          lastVisitDate: String(data.lastVisitDate ?? ''),
          lastComments: String(data.lastComments ?? ''),
        };
      });
      list.sort((a, b) => a.id.localeCompare(b.id));
      callbacks.onPatients(list);
    },
    (err) => {
      try {
        handleFirestoreError(err, OperationType.LIST, patientsPath);
      } catch (wrapped) {
        callbacks.onError(wrapped);
      }
    }
  );

  const unsubVisits = onSnapshot(
    visitsQ,
    (snapshot) => {
      const items = snapshot.docs.map((d) => {
        const data = d.data();
        const record: SavedVisitRecord = {
          visitId: String(data.visitId ?? d.id),
          patientId: String(data.patientId ?? ''),
          patientName: String(data.patientName ?? ''),
          village: String(data.village ?? ''),
          husbandName: String(data.husbandName ?? ''),
          stageType: data.stageType === 'baby' ? 'baby' : 'pregnant',
          stageMonths: Number(data.stageMonths ?? 0),
          bpSystolic: Number(data.bpSystolic ?? 120),
          bpDiastolic: Number(data.bpDiastolic ?? 80),
          comments: String(data.comments ?? ''),
          ashaDutiesCompleted: Array.isArray(data.ashaDutiesCompleted)
            ? data.ashaDutiesCompleted.map(String)
            : [],
          riskLevel:
            data.riskLevel === 'elevated' ||
            data.riskLevel === 'high_risk' ||
            data.riskLevel === 'out_of_range'
              ? data.riskLevel
              : 'normal',
          guidelineNotes: Array.isArray(data.guidelineNotes)
            ? data.guidelineNotes.map(String)
            : [],
          nextFollowupDate: String(data.nextFollowupDate ?? ''),
          approvalStatus:
            data.approvalStatus === 'pending' ||
            data.approvalStatus === 'approved' ||
            data.approvalStatus === 'rejected'
              ? data.approvalStatus
              : 'not_required',
          recordedAt: String(data.recordedAt ?? ''),
          version: Number(data.version ?? 1),
        };
        return { record, ts: timestampToMs(data.createdAt) };
      });
      items.sort((a, b) => b.ts - a.ts || b.record.recordedAt.localeCompare(a.record.recordedAt));
      callbacks.onVisits(items.map((i) => i.record));
    },
    (err) => {
      try {
        handleFirestoreError(err, OperationType.LIST, visitsPath);
      } catch (wrapped) {
        callbacks.onError(wrapped);
      }
    }
  );

  const unsubLogs = onSnapshot(
    logsQ,
    (snapshot) => {
      const items = snapshot.docs.map((d) => {
        const data = d.data();
        const log: ActionLogEntry = {
          id: String(data.id ?? d.id),
          timestamp: String(data.timestamp ?? ''),
          tool: String(data.tool ?? ''),
          summary: String(data.summary ?? ''),
          latencyMs: Number(data.latencyMs ?? 0),
          status:
            data.status === 'flagged' || data.status === 'warning' || data.status === 'undone'
              ? data.status
              : 'ok',
        };
        return { log, ts: timestampToMs(data.createdAt) };
      });
      items.sort((a, b) => b.ts - a.ts || b.log.timestamp.localeCompare(a.log.timestamp));
      callbacks.onActionLogs(items.map((i) => i.log));
    },
    (err) => {
      try {
        handleFirestoreError(err, OperationType.LIST, logsPath);
      } catch (wrapped) {
        callbacks.onError(wrapped);
      }
    }
  );

  return () => {
    unsubPatients();
    unsubVisits();
    unsubLogs();
  };
}

export async function persistCommittedVisit(
  uid: string,
  visit: SavedVisitRecord,
  updatedPatient: PatientRecord,
  logs: ActionLogEntry[]
): Promise<void> {
  const batch = writeBatch(db);
  const cleanVisit = sanitizeVisitFields(visit, uid);
  const cleanPatient = sanitizePatientFields(updatedPatient, uid);

  batch.set(doc(db, 'users', uid, 'visits', cleanVisit.visitId), {
    ...cleanVisit,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });

  batch.update(doc(db, 'users', uid, 'patients', cleanPatient.id), {
    stageType: cleanPatient.stageType,
    stageMonths: cleanPatient.stageMonths,
    lastBpSystolic: cleanPatient.lastBpSystolic,
    lastBpDiastolic: cleanPatient.lastBpDiastolic,
    lastVisitDate: cleanPatient.lastVisitDate,
    lastComments: cleanPatient.lastComments,
    updatedAt: serverTimestamp(),
  });

  for (const log of logs.slice(0, 6)) {
    const cleanLog = sanitizeActionLogFields(log, uid);
    batch.set(doc(db, 'users', uid, 'actionLogs', cleanLog.id), {
      ...cleanLog,
      createdAt: serverTimestamp(),
    });
  }

  try {
    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `users/${uid}/visits/${cleanVisit.visitId}`);
  }
}

export async function persistActionLogs(uid: string, logs: ActionLogEntry[]): Promise<void> {
  if (logs.length === 0) return;
  const batch = writeBatch(db);
  for (const log of logs.slice(0, 8)) {
    const cleanLog = sanitizeActionLogFields(log, uid);
    batch.set(doc(db, 'users', uid, 'actionLogs', cleanLog.id), {
      ...cleanLog,
      createdAt: serverTimestamp(),
    });
  }
  try {
    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `users/${uid}/actionLogs`);
  }
}

export async function persistUndoSavedVisit(
  uid: string,
  visitId: string,
  previousPatient: PatientRecord | null,
  undoLogs: ActionLogEntry[]
): Promise<void> {
  const safeVisitId = clampId(visitId, BLUEPRINT_LIMITS.SHORT_ID_MAX, visitId);
  const batch = writeBatch(db);

  batch.delete(doc(db, 'users', uid, 'visits', safeVisitId));

  if (previousPatient) {
    const cleanPatient = sanitizePatientFields(previousPatient, uid);
    batch.update(doc(db, 'users', uid, 'patients', cleanPatient.id), {
      stageType: cleanPatient.stageType,
      stageMonths: cleanPatient.stageMonths,
      lastBpSystolic: cleanPatient.lastBpSystolic,
      lastBpDiastolic: cleanPatient.lastBpDiastolic,
      lastVisitDate: cleanPatient.lastVisitDate,
      lastComments: cleanPatient.lastComments,
      updatedAt: serverTimestamp(),
    });
  }

  for (const log of undoLogs.slice(0, 4)) {
    const cleanLog = sanitizeActionLogFields(log, uid);
    batch.set(doc(db, 'users', uid, 'actionLogs', cleanLog.id), {
      ...cleanLog,
      createdAt: serverTimestamp(),
    });
  }

  try {
    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, `users/${uid}/visits/${safeVisitId}`);
  }
}

export async function persistSupervisorDecision(
  uid: string,
  visitId: string,
  patientName: string,
  decision: 'approved' | 'rejected'
): Promise<void> {
  const safeVisitId = clampId(visitId, BLUEPRINT_LIMITS.SHORT_ID_MAX, visitId);
  const batch = writeBatch(db);

  batch.update(doc(db, 'users', uid, 'visits', safeVisitId), {
    approvalStatus: decision,
    updatedAt: serverTimestamp(),
  });

  const log = sanitizeActionLogFields(
    {
      id: `LOG-${crypto.randomUUID().slice(0, 8)}`,
      timestamp: new Date().toLocaleTimeString('en-IN', {
        hour12: false,
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
      }),
      tool: 'supervisor_decision',
      summary: `${patientName} referral ${decision.toUpperCase()} by Supervisor/ANM`,
      latencyMs: 24,
      status: decision === 'approved' ? 'ok' : 'warning',
    },
    uid
  );

  batch.set(doc(db, 'users', uid, 'actionLogs', log.id), {
    ...log,
    createdAt: serverTimestamp(),
  });

  try {
    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `users/${uid}/visits/${safeVisitId}`);
  }
}

export async function resetWorkspaceDemo(
  uid: string,
  existingPatients: PatientRecord[],
  existingVisits: SavedVisitRecord[],
  existingLogs: ActionLogEntry[]
): Promise<void> {
  const existingPatientIds = new Set(existingPatients.map((p) => p.id));
  const initialPatientIds = new Set(INITIAL_PATIENTS.map((p) => p.id));

  // Batch 1: Reset 7 initial patients & delete stale visits/logs/custom patients
  const batch1 = writeBatch(db);

  for (const p of INITIAL_PATIENTS) {
    const clean = sanitizePatientFields(p, uid);
    const ref = doc(db, 'users', uid, 'patients', clean.id);
    if (existingPatientIds.has(clean.id)) {
      batch1.update(ref, {
        name: clean.name,
        age: clean.age,
        village: clean.village,
        husbandName: clean.husbandName,
        stageType: clean.stageType,
        stageMonths: clean.stageMonths,
        lastBpSystolic: clean.lastBpSystolic,
        lastBpDiastolic: clean.lastBpDiastolic,
        lastVisitDate: clean.lastVisitDate,
        lastComments: clean.lastComments,
        updatedAt: serverTimestamp(),
      });
    } else {
      batch1.set(ref, {
        ...clean,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }
  }

  for (const existingPatient of existingPatients) {
    if (!initialPatientIds.has(existingPatient.id)) {
      batch1.delete(doc(db, 'users', uid, 'patients', existingPatient.id));
    }
  }

  for (const v of existingVisits) {
    batch1.delete(doc(db, 'users', uid, 'visits', v.visitId));
  }

  for (const l of existingLogs) {
    batch1.delete(doc(db, 'users', uid, 'actionLogs', l.id));
  }

  try {
    await batch1.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `users/${uid}/patients`);
  }

  // Batch 2: Re-seed sample visit VIS-900 and LOG-1 after PAT-106 is guaranteed committed
  const batch2 = writeBatch(db);
  const seedVisit = sanitizeVisitFields(getInitialSeedVisit(), uid);
  batch2.set(doc(db, 'users', uid, 'visits', seedVisit.visitId), {
    ...seedVisit,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });

  const seedLog = sanitizeActionLogFields(getInitialSeedLog(), uid);
  batch2.set(doc(db, 'users', uid, 'actionLogs', seedLog.id), {
    ...seedLog,
    createdAt: serverTimestamp(),
  });

  try {
    await batch2.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `users/${uid}/visits`);
  }
}
