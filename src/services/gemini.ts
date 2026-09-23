import { auth } from '../firebase';

// Schema type names understood by Gemini's responseSchema. Defined locally so
// the @google/genai SDK stays out of the browser bundle (it runs server-side).
export const GenAIType = {
  OBJECT: 'OBJECT',
  ARRAY: 'ARRAY',
  STRING: 'STRING',
  NUMBER: 'NUMBER',
} as const;

interface GeminiRequest {
  model: string;
  contents: unknown[];
  config?: Record<string, unknown>;
}

// Calls Gemini through the /api/gemini serverless function, which holds the
// API key. Returns the model's text output.
export async function generateContent(request: GeminiRequest): Promise<string> {
  const user = auth.currentUser;
  if (!user) {
    throw new Error('Please sign in with Google to use AI analysis.');
  }

  const response = await fetch('/api/gemini', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${await user.getIdToken()}`,
    },
    body: JSON.stringify(request),
  });

  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(data.error || `AI request failed (HTTP ${response.status}).`);
  }
  return data.text;
}
