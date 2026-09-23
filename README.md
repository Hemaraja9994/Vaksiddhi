# VakSiddhi · Motor Speech Assessment Suite

VakSiddhi is a web application for Speech-Language Pathologists (SLPs) to conduct comprehensive assessments of motor speech disorders, with a focus on dysarthria. It combines the Frenchay Dysarthria Assessment 2.0 (FDA-2) framework with oro-motor examination, DDK rate measurement and automated acoustic and speech analysis, and supports regional Indian languages.

Developed and designed by Mr. Hemaraja Nayaka S.

## Features

- **Patient proforma**: case history, onset, course, site of lesion, associated deficits, swallowing and respiratory status.
- **Oro-motor examination**: labial, lingual, velar and laryngeal function.
- **Subsystem assessments**: respiratory, phonatory and resonatory systems.
- **FDA-2 scoring**: reflex, respiration, lips, jaw, palate, laryngeal, tongue and intelligibility.
- **Acoustic voice analysis**: F0, jitter, shimmer and HNR measured from a sustained vowel.
- **DDK rates**: syllables counted automatically from a recording, with rate and rhythm regularity.
- **Speech analysis**: transcription, speaking and articulation rate, pauses, pitch variation, and word recognition against the Rainbow Passage or Counting 1–20.
- **Articulation test** with transcription hints in English and Indian languages.
- **Subsystem profile charts**, treatment goals and **PDF report download**.
- **Cloud records**: sign in with Google to save and sync patient sessions (Firebase Auth + Firestore).
- **Installable** from Chrome or Edge ("Install VakSiddhi" in the address bar), or add to the home screen on mobile.

## How the speech analysis works

All analysis runs **on the clinician's device, in the browser**. There are no AI subscriptions or API keys, and patient recordings are never uploaded.

| Measure | Method | Code |
| --- | --- | --- |
| F0, voicing | Normalised cross-correlation pitch tracking with octave-error correction | `src/lib/speech/dsp.ts` |
| Jitter, shimmer | Cycle-by-cycle period and peak-to-peak amplitude, Praat-style local measures | `dsp.ts` |
| HNR | Autocorrelation at the pitch period (Boersma 1993) | `dsp.ts` |
| DDK count and rate | Voiced intensity peaks (syllable nuclei, after de Jong & Wempe 2009) | `dsp.ts` |
| Speaking/articulation rate, pauses | Syllable nuclei plus silences of 250 ms or more | `dsp.ts` |
| Transcription | [OpenAI Whisper](https://github.com/openai/whisper) (base, multilingual, MIT licence) via [Transformers.js](https://github.com/huggingface/transformers.js), on WebGPU or WebAssembly | `src/lib/speech/analysis.worker.ts` |
| Reference ranges and summary | Published screening thresholds (Praat/MDVP voice norms, Duffy DDK norms) | `src/lib/speech/interpret.ts` |

Details:

- Recordings are captured as **uncompressed PCM with the browser's noise suppression, echo cancellation and auto-gain turned off** (`src/lib/speech/recorder.ts`). Those filters and lossy compression distort jitter, shimmer and HNR.
- Analysis runs in a Web Worker so the interface stays responsive.
- The Whisper model (~130 MB) downloads from the Hugging Face CDN **the first time transcription is used**, then is cached by the browser. Acoustic and DDK measures need no download.
- Clinicians can listen back to and download each recording as WAV.

> These are automated estimates from an uncalibrated microphone and are an aid to clinical judgement, not a diagnosis. Speech recognition tends to "correct" misarticulated words toward real words, so transcripts must be checked by ear before scoring PCC or articulation. Whisper's accuracy for Kannada, Telugu, Tamil and Malayalam is noticeably lower than for English and Hindi.

## Deployment

The app is a static site; any static host works. Configuration for each is included:

| Host | Config | Notes |
| --- | --- | --- |
| Netlify | `netlify.toml`, `public/_headers` | Connect the GitHub repo, or drag the `dist/` folder onto the Deploys page |
| Vercel | `vercel.json` | Import the GitHub repo; settings are picked up automatically |

Cloudflare Pages is not supported because the speech runtime (`ort-wasm-*.wasm`, about 27 MB) exceeds its 25 MB per-file limit.

After deploying to a **new domain**, add it in the [Firebase console](https://console.firebase.google.com/) under project `gen-lang-client-0754863789` → **Authentication → Settings → Authorized domains**. Otherwise Google sign-in fails with `auth/unauthorized-domain`.

No environment variables are needed.

### Firestore rules

Patient records are stored per user at `users/{uid}/records/{recordId}`. `firestore.rules` allows each user to read and write only their own records. Deploy the rules with:

```bash
npx firebase-tools deploy --only firestore:rules
```

## Local development

Requires Node.js 22.18 or newer.

```bash
npm install
npm run dev
```

This serves the app at http://localhost:3000.

| Command | Purpose |
| --- | --- |
| `npm run build` | Production build into `dist/` |
| `npm run preview` | Serve the production build locally |
| `npm run lint` | Type-check the project |
| `npm test` | Run the signal-processing tests (synthetic voices with known F0, jitter, shimmer, noise and syllable counts) |

## Project structure

```
src/App.tsx                     Application UI and assessment logic
src/lib/speech/dsp.ts           Pitch, jitter, shimmer, HNR, syllable and pause analysis
src/lib/speech/interpret.ts     Reference ranges, findings, summaries, word-recognition scoring
src/lib/speech/recorder.ts      Lossless microphone capture (AudioWorklet)
src/lib/speech/analysis.worker.ts  Web Worker: DSP and Whisper transcription
src/lib/speech/client.ts        Promise API over the worker
src/lib/audio.ts                Resampling and WAV encoding
src/firebase.ts                 Firebase initialisation and helpers
tests/dsp.test.ts               Signal-processing tests
public/                         Icons, web app manifest, headers
firestore.rules                 Firestore security rules
```
