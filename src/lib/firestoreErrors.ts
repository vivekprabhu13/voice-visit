import { auth, FIREBASE_PROJECT_ID, FIRESTORE_DATABASE_ID } from './firebase.ts';

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null
): never {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo:
        auth.currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
    operationType,
    path,
  };
  const serialized = JSON.stringify(errInfo);
  console.error('Firestore Error: ', serialized);
  throw new Error(serialized);
}

export function formatUserFriendlyFirestoreError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  let extracted = raw;
  try {
    const parsed = JSON.parse(raw) as Partial<FirestoreErrorInfo>;
    if (typeof parsed.error === 'string' && parsed.error.length > 0) {
      extracted = parsed.error;
    }
  } catch {
    // Not JSON-wrapped
  }

  if (/Free daily .* \(free tier database\)|Quota exceeded/i.test(extracted)) {
    return `Firestore daily free-tier quota exceeded (resets midnight Pacific). Upgrade at https://console.firebase.google.com/project/${FIREBASE_PROJECT_ID}/firestore/databases/${FIRESTORE_DATABASE_ID}/data?openUpgradeDialog=true`;
  }
  if (/Missing or insufficient permissions|PERMISSION_DENIED/i.test(extracted)) {
    return 'Permission denied while saving to Cloud Firestore. Please verify you are signed in with a verified Google account and retry.';
  }
  if (/offline|unavailable|network/i.test(extracted)) {
    return 'Could not reach Cloud Firestore right now. Check your connection and tap Retry Save.';
  }
  return extracted || 'Could not save to Cloud Firestore. Please tap Retry Save.';
}
