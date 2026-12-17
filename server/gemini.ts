import { GoogleGenAI } from '@google/genai';

function getGeminiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) {
    throw new Error('GEMINI_API_KEY is not configured in server secrets.');
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
  });
}

const LOW_LATENCY_MODEL = 'gemini-3.5-flash-lite';

export async function runLowLatencyAuthAssistant(params: {
  prompt: string;
  context?: string;
}): Promise<{ text: string; model: string; latencyMs: number }> {
  if (!process.env.GEMINI_API_KEY) {
    throw new Error('GEMINI_API_KEY is not configured in server secrets.');
  }

  const startedAt = Date.now();
  const systemInstruction = `You are the Sandeep Auth Developer Assistant for Sandeep Developments (https://auth.s-d.us.ci).
Provide concise, accurate, low-latency answers about integrating Sandeep Auth REST endpoints (/v1/auth/register, /v1/auth/login, /v1/auth/verify-email, /v1/auth/forgot-password, /v1/auth/reset-password, /v1/auth/refresh, /v1/auth/logout, /v1/auth/me, /v1/projects, /v1/keys, /v1/analytics), TypeScript/React SDK integration, webhook HMAC signature verification (X-Sandeep-Signature), and security best practices.
Never invent fake secrets or suggest storing private API keys in browser code.`;

  const input = params.context
    ? `Context:\n${params.context}\n\nQuestion:\n${params.prompt}`
    : params.prompt;

  const interaction = await getGeminiClient().interactions.create({
    model: LOW_LATENCY_MODEL,
    input,
    system_instruction: systemInstruction,
    store: false,
  });

  const latencyMs = Date.now() - startedAt;
  const text = interaction.output_text?.trim() || 'No response returned.';
  return { text, model: LOW_LATENCY_MODEL, latencyMs };
}

export async function summarizeSecurityEventsLowLatency(eventsSummary: string): Promise<{
  text: string;
  model: string;
  latencyMs: number;
}> {
  if (!process.env.GEMINI_API_KEY) {
    throw new Error('GEMINI_API_KEY is not configured in server secrets.');
  }

  const startedAt = Date.now();
  const interaction = await getGeminiClient().interactions.create({
    model: LOW_LATENCY_MODEL,
    input: `Analyze these real Sandeep Auth audit & authentication events and summarize security posture, anomalies, and recommended actions in 3-5 concise bullets:\n\n${eventsSummary}`,
    system_instruction: 'You are a security operations analyst for Sandeep Auth. Report only facts present in the supplied logs.',
    store: false,
  });

  return {
    text: interaction.output_text?.trim() || 'No summary generated.',
    model: LOW_LATENCY_MODEL,
    latencyMs: Date.now() - startedAt,
  };
}
