## Demo

▶️ [Watch the 90-second demo](https://drive.google.com/file/d/1UJaLKgj4MuIeYZ5ezBgdrGSFETfQ4s4a/view?usp=drive_link)

*Speak a home visit in Hinglish or English. The agent looks up the patient, checks the guideline rules, reads the record back for confirmation, and escalates high-risk readings (BP ≥ 140/90) for human approval. All patient data in the demo is synthetic.*

# VoiceVisit — a voice-first visit logger for ASHA workers

> Speak a home visit in Hinglish or English. The agent finds the woman, checks the visit against guideline rules, saves the record, schedules the follow-up, and sends high-risk cases to a supervisor for approval. It reads the result back aloud, and you can correct or undo it.

Built with Google Gemini for the **Build with Gemini** hackathon, Problem Statement 2: *Voice-Driven Agentic Workflow Automation*.

> **Demo only.** All patients are synthetic. The guideline rules are illustrative and are **not clinical guidance**. Do not use this with real patient data.

---

## The problem

ASHAs (Accredited Social Health Activists) are community health workers who visit pregnant women and newborns at home. After each visit they record BP, supplements, immunisations and the next visit date in registers and apps. That is slow, done in the evening from memory, and a high-risk reading (for example raised BP in pregnancy) can sit unflagged for days.

VoiceVisit lets her do it by voice, on the spot.

## What it does

- **Push-to-talk visit capture.** Hold the mic, say the visit, release. Example: *"Lakshmi, saat mahine, BP 130 by 90, iron ki goli di hai."*
- **Agentic workflow, not just transcription.** Gemini calls tools to look up the beneficiary, validate and stage a visit draft, apply guideline rules, set the follow-up date, and flag risk.
- **Read-back before save.** Nothing is committed until the worker confirms.
- **Spoken correction.** *"Nahi, 140 by 90"* updates the draft.
- **Undo.** Reverts the visit and the patient snapshot together.
- **Human approval.** Visits at BP ≥ 140/90 are marked high-risk and wait in the supervisor queue for Approve / Reject.
- **Action view.** A live timeline of each tool call and its status.
- **Per-user data.** Sign in with Google; each user gets an isolated workspace in Cloud Firestore, seeded with synthetic patients.

## How it works

```
 Mic (push-to-talk)
      │  audio blob
      ▼
 React client ──POST /api/visit/transcribe──▶ Express server ──▶ Gemini (speech to text)
      │                                              │
      │──POST /api/visit/chat──────────────────────▶ │ Gemini function-calling loop
      │                                              │   lookup_beneficiary
      │                                              │   stage_visit_draft
      │                                              │   confirm_staged_visit
      │                                              │   undo_last_visit
      │◀── reply text + tool results ────────────────┘
      │──POST /api/visit/tts───────────────────────▶ Gemini TTS ──▶ spoken read-back
      ▼
 Cloud Firestore  (users/{uid}/patients, visits, actionLogs)
```

| Layer | Technology |
|---|---|
| Client | React 19, Vite, Tailwind CSS 4, Motion, Lucide |
| Server | Node 22, Express, TypeScript (run with `tsx`) |
| AI | `@google/genai` — transcription, tool-calling chat, TTS |
| Auth and data | Firebase Authentication (Google), Cloud Firestore |
| Hosting | Google Cloud Run (Dockerfile included) |

**Voice approach.** This version is request/response push-to-talk: record, transcribe, reason with tools, then speak the answer. It does not stream audio over the Gemini Live API, so you cannot interrupt the agent while it speaks.

## Project layout

```
server.ts                  Express API, Gemini model fallbacks, tool definitions
src/App.tsx                Auth, tabs, TTS playback, save/undo orchestration
src/components/            VisitChat, SupervisorPanel, PatientRoster
src/data/                  Guideline rules and synthetic patients
src/lib/firestoreStore.ts  Firestore reads/writes and input sanitising
firestore.rules            Owner-bound, schema-validated security rules
security_spec.md           Rule invariants and attack cases
Dockerfile                 Cloud Run image
```

## Run locally

Prerequisites: Node 22+, a Gemini API key, and a Firebase project with Google sign-in and Firestore enabled.

```bash
npm install
cp .env.example .env        # set GEMINI_API_KEY
npm run dev                 # http://localhost:3000
```

Type-check with `npm run lint`.

Use Chrome and allow microphone access. Microphone capture needs `localhost` or HTTPS.

### Configuration

| Variable | Purpose |
|---|---|
| `GEMINI_API_KEY` | Gemini API key. Server-side only; never ship it to the browser. |
| `APP_URL` | Public URL of the app (used on Cloud Run). |

`firebase-applet-config.json` holds the Firebase **web** config. These values identify the project and are public by design. Access is controlled by `firestore.rules` and Authentication. Add your own domain under **Firebase Console → Authentication → Settings → Authorized domains**.

Copy firebase-applet-config.example.json to firebase-applet-config.json and fill in your own Firebase web config.

## Deploy to Google Cloud Run

```bash
gcloud config set project YOUR_PROJECT_ID

gcloud services enable run.googleapis.com cloudbuild.googleapis.com \
  artifactregistry.googleapis.com secretmanager.googleapis.com firestore.googleapis.com

# Store the key in Secret Manager
gcloud secrets create GEMINI_API_KEY --replication-policy=automatic
printf %s "YOUR_API_KEY" | gcloud secrets versions add GEMINI_API_KEY --data-file=-

# Let the Cloud Run runtime service account read it
gcloud secrets add-iam-policy-binding GEMINI_API_KEY \
  --member="serviceAccount:YOUR_RUNTIME_SERVICE_ACCOUNT" \
  --role="roles/secretmanager.secretAccessor"

# Deploy the Firestore rules
firebase deploy --only firestore:rules --project YOUR_PROJECT_ID

# Build and deploy
gcloud run deploy voicevisit-app --source . --region asia-southeast1 \
  --set-secrets="GEMINI_API_KEY=GEMINI_API_KEY:latest"
```

Add `--allow-unauthenticated` only for a public demo, and read the limitations below first: the API endpoints are not yet protected by sign-in.

## Data model and security

Data lives under `users/{uid}`:

- `patients/{id}` — synthetic beneficiary records
- `visits/{id}` — confirmed visits with risk level, notes, follow-up date and approval status
- `actionLogs/{id}` — tool-call audit entries
- `private/info` — the user's email, kept apart from the profile

`firestore.rules` denies everything by default, requires a verified signed-in owner, validates field sets and sizes, requires the patient to exist before a visit can reference it, and locks `approved` / `rejected` referrals. `security_spec.md` lists the attack cases the rules are meant to block.

## Demo script (about 90 seconds)

1. Sign in. The roster loads with synthetic patients (two share the name Lakshmi).
2. Hold the mic: *"Lakshmi Devi, saat mahine, BP 130 by 90, iron ki goli di."* The agent reads the draft back.
3. Say *"Nahi, 140 by 90."* The draft updates and is flagged high-risk.
4. Confirm. The visit is saved and a follow-up is scheduled.
5. Open the Supervisor tab and approve the referral.
6. Say *"Undo."* The visit and the patient snapshot revert.

## Known limitations

- Push-to-talk, not streaming Live API audio, so no barge-in.
- Guideline rules are a small illustrative set, not validated clinical logic.
- Latency values shown in the action log are not measured end to end. Treat them as placeholders until they are wired to real timings.
- The server's chat, transcription and TTS endpoints do not verify the Firebase ID token. Add token verification and rate limiting before any public deployment.
- The signed-in user can act as supervisor for their own visits. A real deployment needs a separate supervisor identity.
- Model names in `server.ts` are tried in order with fallback. Confirm they exist for your key and region.

## Roadmap

- Stream audio with the Gemini Live API for natural interruption and corrections.
- Verify Firebase ID tokens on every API call.
- Separate ASHA and supervisor roles with real approval routing.
- Measure and display true latency per step.
- Offline capture and Indian-language expansion beyond Hinglish.

## Disclaimer

VoiceVisit is a hackathon prototype for demonstration. It is not a medical device and does not give clinical advice.
