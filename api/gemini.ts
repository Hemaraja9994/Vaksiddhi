import { GoogleGenAI } from '@google/genai';
import { createRemoteJWKSet, jwtVerify } from 'jose';

// Server-side proxy for Gemini. The API key lives only in the Vercel
// environment (GEMINI_API_KEY) and is never shipped to the browser.
// Callers must present a Firebase ID token from a signed-in user.

const FIREBASE_PROJECT_ID = process.env.FIREBASE_PROJECT_ID || 'gen-lang-client-0754863789';
const ALLOWED_MODELS = new Set(['gemini-3-flash-preview']);
const MAX_BODY_BYTES = 4 * 1024 * 1024;

const firebaseJwks = createRemoteJWKSet(
  new URL('https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com'),
);

function json(status: number, body: unknown) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  });
}

async function verifyFirebaseUser(request: Request) {
  const header = request.headers.get('authorization') || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : '';
  if (!token) return null;
  try {
    const { payload } = await jwtVerify(token, firebaseJwks, {
      issuer: `https://securetoken.google.com/${FIREBASE_PROJECT_ID}`,
      audience: FIREBASE_PROJECT_ID,
    });
    return payload.sub ? payload : null;
  } catch {
    return null;
  }
}

export async function POST(request: Request) {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    return json(500, { error: 'AI analysis is not configured on the server (GEMINI_API_KEY missing).' });
  }

  const user = await verifyFirebaseUser(request);
  if (!user) {
    return json(401, { error: 'Please sign in with Google to use AI analysis.' });
  }

  const raw = await request.text();
  if (raw.length > MAX_BODY_BYTES) {
    return json(413, { error: 'Recording is too long. Please keep samples under about 90 seconds.' });
  }

  let body: { model?: unknown; contents?: unknown; config?: unknown };
  try {
    body = JSON.parse(raw);
  } catch {
    return json(400, { error: 'Invalid request body.' });
  }

  const { model, contents, config } = body;
  if (typeof model !== 'string' || !ALLOWED_MODELS.has(model)) {
    return json(400, { error: 'Unsupported model.' });
  }
  if (!Array.isArray(contents) || contents.length === 0) {
    return json(400, { error: 'Missing contents.' });
  }

  try {
    const ai = new GoogleGenAI({ apiKey });
    const response = await ai.models.generateContent({
      model,
      contents,
      config: config && typeof config === 'object' ? config : undefined,
    });
    return json(200, { text: response.text ?? '' });
  } catch (err) {
    console.error('Gemini request failed:', err);
    return json(502, { error: 'The AI service could not process this recording. Please try again.' });
  }
}
