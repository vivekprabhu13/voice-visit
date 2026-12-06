# VoiceVisit — ASHA Field Companion

Voice-first AI visit logger and clinical guideline assistant for India's ASHA & Anganwadi community health workers, built with React, Express, `@google/genai`, Firebase Auth (Google Sign-In), Cloud Firestore, and ready for Google Cloud Run.

## Features

- **Mobile-Resolution Field App**: Designed for one-handed mobile use (`396px` viewport on desktop, full screen on mobile) with Push-to-Talk voice recording ("Hold to speak, release to process" via Gemini Audio Transcription), natural Gemini TTS voice read-back, and 1-tap Hinglish/English sample phrases.
- **Persistent Cloud Firestore Registry**: Signed-in ASHA workers sync woman patient records, confirmed visits, and live tool action logs under owner-isolated Cloud Firestore collections (`/users/{userId}/patients`, `/users/{userId}/visits`, `/users/{userId}/actionLogs`).
- **ASHA Worker Duties & Guideline Grounding**: Validates Blood Pressure (`>= 140/90` flagged as High-Risk PIH for ANM/Supervisor approval; out-of-range readings challenged) and tracks IFA (Iron) tablets, ANC checkups, HBNC visits, and immunizations.
- **Spoken Corrections & Atomic Undo**: Supports mid-conversation corrections (e.g., `"Nahi, 140 by 90"`) and safe confirmation/undo that reverts both the visit record and patient snapshot in Cloud Firestore.
- **Supervisor Dashboard**: Live agent tool-call timeline with latency tracking and Approve / Reject workflow for high-risk referrals with terminal state locking.

---

## Local Development

1. Install dependencies:
   ```bash
   npm install
   ```
2. Configure environment variables (copy `.env.example` to `.env` and set `GEMINI_API_KEY`):
   ```bash
   cp .env.example .env
   ```
3. Run the unified Express + Vite development server on port `3000`:
   ```bash
   npm run dev
   ```
4. Validate TypeScript & Firestore security rules:
   ```bash
   npm run lint
   npx eslint firestore.rules
   ```

---

## Deploying to Google Cloud Run

### 1. Environment & Prerequisites

Install the [Google Cloud CLI (`gcloud`)](https://cloud.google.com/sdk/docs/install) and [Firebase CLI (`firebase-tools`)](https://firebase.google.com/docs/cli), then enable required Google Cloud APIs on your project (`build-with-gemini-516911`):

```bash
gcloud auth login
gcloud config set project build-with-gemini-516911

gcloud services enable \
  run.googleapis.com \
  cloudbuild.googleapis.com \
  artifactregistry.googleapis.com \
  secretmanager.googleapis.com \
  firestore.googleapis.com
```

### 2. Secret Manager Setup (`GEMINI_API_KEY`)

Never hardcode API keys or credentials in source code or Dockerfiles. Store `GEMINI_API_KEY` in Google Cloud Secret Manager and grant the Cloud Run runtime service account access:

```bash
# Create and populate the secret
gcloud secrets create GEMINI_API_KEY --replication-policy="automatic"
echo -n "YOUR_API_KEY" | gcloud secrets versions add GEMINI_API_KEY --data-file=-

# Grant the default Cloud Run service account access to read the secret
gcloud secrets add-iam-policy-binding GEMINI_API_KEY \
  --member="serviceAccount:1073650783229-compute@developer.gserviceaccount.com" \
  --role="roles/secretmanager.secretAccessor"
```

### 3. Database Security Configuration (Cloud Firestore)

VoiceVisit uses strict, owner-bound, schema-validated Firestore Security Rules in `firestore.rules` (enforcing verified Google Auth, parent existence checks, strict field allowlists, PII isolation, and terminal state locking):

```bash
firebase deploy --only firestore:rules --project build-with-gemini-516911
```

Key isolation pattern enforced in `firestore.rules`:
- `/users/{userId}` — Non-PII workspace profile (`isOwner(userId) || isAdmin()`)
- `/users/{userId}/private/info` — Isolated PII email document (`isOwner(userId)` only)
- `/users/{userId}/patients/{patientId}` — Beneficiary records (`isOwner(userId)` + `ownerId == userId` list enforcement)
- `/users/{userId}/visits/{visitId}` — Visit records with patient existence check & terminal referral status lock (`approved` / `rejected`)
- `/users/{userId}/actionLogs/{logId}` — Immutable agent action audit log

Remember to add your deployed Cloud Run hostname (`*.run.app`) to **Firebase Console > Authentication > Settings > Authorized domains** so Google Sign-In (`signInWithPopup`) works on your Cloud Run URL.

### 4. Cloud Run Deployment Flow

Build and deploy directly from source using the included `Dockerfile`:

```bash
gcloud run deploy voicevisit-app \
  --source . \
  --region asia-southeast1 \
  --allow-unauthenticated \
  --set-secrets="GEMINI_API_KEY=GEMINI_API_KEY:latest"
```

### 5. Required Campaign Verification Labeling

Apply the verification label to the deployed Cloud Run service:

```bash
gcloud run services update voicevisit-app \
  --update-labels=dev-tutorial=cloud-run-ai-challenge \
  --region=asia-southeast1
```
