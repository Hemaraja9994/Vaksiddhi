# VakSiddhi · Motor Speech Assessment Suite

VakSiddhi is a web application for Speech-Language Pathologists (SLPs) to conduct comprehensive assessments of motor speech disorders, with a focus on dysarthria. It combines the Frenchay Dysarthria Assessment 2.0 (FDA-2) framework with oro-motor examination, DDK rate measurement and AI-assisted speech analysis, and supports regional Indian languages.

Developed and designed by Mr. Hemaraja Nayaka S.

## Features

- **Patient proforma**: case history, onset, course, site of lesion, associated deficits, swallowing and respiratory status.
- **Oro-motor examination**: labial, lingual, velar and laryngeal function.
- **Subsystem assessments**: respiratory, phonatory and resonatory systems.
- **FDA-2 scoring**: reflex, respiration, lips, jaw, palate, laryngeal, tongue and intelligibility.
- **DDK rates**: AMR/SMR with optional AI counting from a recording.
- **Articulation and speech analysis**: record a sample and get transcription, PCC, error analysis and acoustic estimates from Google Gemini.
- **Subsystem profile charts**, treatment goals and **PDF report download**.
- **Cloud records**: sign in with Google to save and sync patient sessions (Firebase Auth + Firestore).
- **Installable**: can be installed as an app from Chrome or Edge ("Install VakSiddhi" in the address bar), or added to the home screen on mobile.

> AI output is an aid to clinical judgement, not a diagnosis. Acoustic values estimated by the model (jitter, shimmer, HNR, F0) are approximations and should be verified with dedicated acoustic software (such as Praat) when they matter.

## Architecture

| Part | Technology |
| --- | --- |
| Frontend | React 19, Vite 6, Tailwind CSS 4, Recharts, Motion |
| Auth and data | Firebase Authentication (Google) and Cloud Firestore |
| AI | Google Gemini (`gemini-3-flash-preview`) via a serverless function |
| Hosting | Vercel (static site + `api/` serverless functions) |

**Keeping the Gemini key secret.** The browser never talks to Gemini directly. Recordings are converted to 16 kHz mono WAV in the browser (`src/lib/audio.ts`) and posted to `/api/gemini` (`api/gemini.ts`), which:

1. verifies the caller's Firebase ID token (only signed-in users can use AI features);
2. only allows the approved model and limits request size;
3. calls Gemini with `GEMINI_API_KEY`, which exists only in the server environment.

Patient records are stored per user at `users/{uid}/records/{recordId}`. `firestore.rules` allows each user to read and write only their own records.

## Deploying to Vercel

1. Import the GitHub repository at [vercel.com/new](https://vercel.com/new). The settings in `vercel.json` are picked up automatically (framework Vite, output `dist`).
2. Under **Settings → Environment Variables**, add `GEMINI_API_KEY` (from [Google AI Studio → API keys](https://aistudio.google.com/apikey)) for the Production and Preview environments, then redeploy.
3. In the [Firebase console](https://console.firebase.google.com/) for project `gen-lang-client-0754863789`, open **Authentication → Settings → Authorized domains** and add your Vercel domain (for example `vaksiddhi.vercel.app`) plus any custom domain. Without this, Google sign-in fails with `auth/unauthorized-domain`.
4. Optional: add a custom domain under **Settings → Domains**, and point the `bit.ly/Vaksiddhi` short link used by the Share button at the new address.

Every push to `main` then deploys to production, and other branches get preview URLs.

### Firestore rules

The security rules are deployed separately with the Firebase CLI:

```bash
npx firebase-tools deploy --only firestore:rules
```

## Local development

Requires Node.js 20 or newer.

```bash
npm install
npm run dev
```

This serves the app at http://localhost:3000. Everything works except AI analysis, which needs the serverless function. To run the app together with `/api/gemini`, create `.env.local` with `GEMINI_API_KEY=...` and use the Vercel CLI:

```bash
npm run dev:full
```

Other scripts:

| Command | Purpose |
| --- | --- |
| `npm run build` | Production build into `dist/` |
| `npm run preview` | Serve the production build locally |
| `npm run lint` | Type-check the project |

## Environment variables

| Name | Where | Purpose |
| --- | --- | --- |
| `GEMINI_API_KEY` | Vercel (server only) | Gemini API key used by `api/gemini.ts` |
| `FIREBASE_PROJECT_ID` | Vercel (optional) | Overrides the Firebase project used to verify sign-in tokens |

The Firebase web configuration in `firebase-applet-config.json` is public by design. Access to data is controlled by Firestore security rules, not by keeping that config secret.

## Project structure

```
api/gemini.ts            Serverless Gemini proxy (auth-checked)
src/App.tsx              Application UI and assessment logic
src/services/gemini.ts   Client helper that calls /api/gemini
src/lib/audio.ts         Recording → 16 kHz WAV conversion
src/firebase.ts          Firebase initialisation and helpers
src/types.ts             Shared types
public/                  Icons and web app manifest
firestore.rules          Firestore security rules
vercel.json              Hosting, headers and function settings
```
