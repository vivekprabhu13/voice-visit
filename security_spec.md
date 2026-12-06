# VoiceVisit Security Specification (Phase 0 TDD)

## 1. Data Invariants
1. **Default-Deny Baseline**: Every unmapped path under `/databases/{database}/documents` is rejected (`allow read, write: if false`).
2. **Verified Identity & Owner Isolation**: Only Google-authenticated users with `request.auth.token.email_verified == true` may read or write under their own `/users/{userId}` tree (`request.auth.uid == userId`).
3. **Master Gate Parent Check**: No `patients`, `visits`, or `actionLogs` document may exist without an existing parent `/users/{userId}` document.
4. **Global Consistency on Visits**: Creating `/users/{userId}/visits/{visitId}` requires the referenced `patientId` document to already exist at `/users/{userId}/patients/{patientId}`.
5. **No Self-Assigned Roles**: On `/users/{userId}` creation, `role` must strictly be `'asha'` unless the verified user matches the bootstrapped admin identity. Users cannot escalate their `role` on update.
6. **PII Isolation**: User email is isolated in `/users/{userId}/private/info`, readable and writable strictly by `isOwner(userId)`.
7. **Terminal State Locking on Referrals**: Once a visit's `approvalStatus` reaches `'approved'` or `'rejected'`, subsequent client updates are blocked (only `pending` -> `approved`/`rejected` is permitted, or `isAdmin()` override).
8. **Temporal & Immutable Field Integrity**: `createdAt` must equal `request.time` on creation and never change on update; `updatedAt` must equal `request.time` on both creation and update; `ownerId` and `patientId` are immutable.
9. **Strict Schema & Array Bounds**: Every write validates exact key sets (`hasAll` + `hasOnly`), string `.size()` bounds, ID regex `^[a-zA-Z0-9_\-]+$`, numeric ranges, and array length + element type guards.
10. **Query Enforcer**: All `allow list` rules explicitly validate `resource.data.ownerId == userId` (or `resource.data.uid == request.auth.uid`), never delegating security to client queries.

## 2. The "Dirty Dozen" Attack Payloads (Expected: `PERMISSION_DENIED`)
1. **Unauthenticated Read/Write**: Request with `auth == null` reading `/users/u1/patients/PAT-101`.
2. **Unverified Email Spoofing**: Request with `auth.token.email == 'vivekprabhu13@gmail.com'` and `auth.token.email_verified == false`.
3. **Cross-User Tenant Read (IDOR)**: User `u2` reading `/users/u1/visits/VIS-900`.
4. **Self-Assigned Admin/Supervisor Role**: User `u2` creating `/users/u2` with `{ uid: "u2", role: "supervisor", ... }`.
5. **Shadow Ghost Field Injection**: Creating a patient with `{ ..., isVerifiedAdmin: true }`.
6. **Owner Spoofing**: User `u2` creating `/users/u2/patients/PAT-999` with `{ ..., ownerId: "u1" }`.
7. **Orphaned Visit (Missing Patient)**: Creating `/users/u1/visits/VIS-X` referencing non-existent `patientId: "PAT-MISSING"`.
8. **Terminal Referral Re-open**: Updating a visit whose `approvalStatus == "approved"` back to `"pending"`.
9. **Client Timestamp Forgery**: Creating a visit with `createdAt: Timestamp(2020-01-01)`.
10. **ID Poisoning / Buffer Exhaustion**: Writing to `/users/u1/patients/<200-char string>` or `comments` > 350 chars.
11. **Unbounded Array / Invalid Element Type**: Creating a visit with `ashaDutiesCompleted: [12345]` or > 15 items.
12. **Blanket Collection List Without Owner Scope**: Listing `/users/u1/visits` without matching `ownerId == userId` or by non-owner `u2`.
