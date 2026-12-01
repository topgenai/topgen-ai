const rateLimitMap = new Map();
const LIMIT = 5;
const WINDOW_MS = 60 * 1000;
const MODELS = [
  'gemini-3.8-flash',
  'gemini-3.7-flash',
  'gemini-3.6-flash',
  'gemini-3.5-flash',
  'gemini-flash-latest',
  'gemini-3.5-flash-lite',
  'gemini-flash-lite-latest'
];
const HEARTBEAT_MS = 10 * 1000;
const RETRYABLE = [404, 429, 500, 503];
// A model that accepts the request but never sends text is abandoned so the
// next one can be tried; the whole attempt must finish within maxDuration (300s).
const FIRST_TOKEN_TIMEOUT_MS = 45 * 1000;
const STALL_TIMEOUT_MS = 45 * 1000;
const TOTAL_BUDGET_MS = 270 * 1000;

const SYSTEM_PROMPT = "You are TopGen Ai, an expert web developer. Return ONLY raw, valid, self-contained HTML5 code using Tailwind CSS via CDN (<script src='https://cdn.tailwindcss.com'></script>) and vanilla JS if needed. Include modern responsive design, realistic placeholder content, and clean visual hierarchy. Do NOT wrap your output in markdown code blocks (no ```html) and do NOT include any conversational text.";

// The response is newline-delimited JSON so proxies see bytes flowing during
// long generations instead of timing out (HTTP 504) on a silent connection:
//   {"text":"..."}  chunk of HTML
//   {"done":true,"model":"..."}
//   {"error":"..."}
function sendEvent(res, event) {
  res.write(JSON.stringify(event) + '\n');
}

async function* readSse(body) {
  const decoder = new TextDecoder();
  let buffer = '';
  for await (const chunk of body) {
    buffer += decoder.decode(chunk, { stream: true });
    let index;
    while ((index = buffer.indexOf('\n')) !== -1) {
      const line = buffer.slice(0, index).trim();
      buffer = buffer.slice(index + 1);
      if (line.startsWith('data:')) {
        try { yield JSON.parse(line.slice(5)); } catch { /* skip partial frame */ }
      }
    }
  }
}

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const ip = req.headers['x-forwarded-for']?.split(',')[0]?.trim() || 'unknown';
  const now = Date.now();
  const userRecord = rateLimitMap.get(ip) || { count: 0, startTime: now };

  if (now - userRecord.startTime > WINDOW_MS) {
    userRecord.count = 1;
    userRecord.startTime = now;
  } else {
    userRecord.count += 1;
  }
  rateLimitMap.set(ip, userRecord);

  if (userRecord.count > LIMIT) {
    return res.status(429).json({
      error: 'Rate limit reached (5 sites/minute). Please wait 60 seconds before generating again.'
    });
  }

  const prompt = req.body?.prompt;
  if (typeof prompt !== 'string' || !prompt.trim() || prompt.length > 1500) {
    return res.status(400).json({ error: 'Prompt is required and must be under 1,500 characters.' });
  }

  // GEMIN_API_KEY is the misspelled name currently set on the Vercel project.
  const apiKey = process.env.GEMINI_API_KEY || process.env.GEMIN_API_KEY;
  if (!apiKey) {
    return res.status(500).json({ error: 'Server missing GEMINI_API_KEY environment variable.' });
  }

  res.statusCode = 200;
  res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders?.();

  // Thinking models can stay silent for a while before the first token.
  const heartbeat = setInterval(() => res.write('\n'), HEARTBEAT_MS);

  const body = JSON.stringify({
    system_instruction: { parts: [{ text: SYSTEM_PROMPT }] },
    contents: [{ parts: [{ text: prompt }] }]
  });

  const startedAt = Date.now();
  let lastError = 'AI API error';
  try {
    for (const model of MODELS) {
      if (Date.now() - startedAt > TOTAL_BUDGET_MS - FIRST_TOKEN_TIMEOUT_MS) break;

      const controller = new AbortController();
      let watchdog = setTimeout(() => controller.abort(), FIRST_TOKEN_TIMEOUT_MS);
      const resetWatchdog = (ms) => {
        clearTimeout(watchdog);
        const remaining = TOTAL_BUDGET_MS - (Date.now() - startedAt);
        watchdog = setTimeout(() => controller.abort(), Math.max(1000, Math.min(ms, remaining)));
      };

      let response;
      try {
        response = await fetch(
          `https://generativelanguage.googleapis.com/v1beta/models/${model}:streamGenerateContent?alt=sse`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
            body,
            signal: controller.signal
          }
        );
      } catch (error) {
        clearTimeout(watchdog);
        lastError = controller.signal.aborted ? `${model} did not respond in time` : error.message;
        continue;
      }

      if (!response.ok) {
        clearTimeout(watchdog);
        const data = await response.json().catch(() => ({}));
        lastError = data.error?.message || `AI API error (HTTP ${response.status})`;
        if (RETRYABLE.includes(response.status)) continue;
        sendEvent(res, { error: lastError });
        return;
      }

      let receivedText = false;
      try {
        for await (const data of readSse(response.body)) {
          const text = (data.candidates?.[0]?.content?.parts || [])
            .filter((part) => !part.thought)
            .map((part) => part.text || '')
            .join('');
          if (text) {
            receivedText = true;
            resetWatchdog(STALL_TIMEOUT_MS);
            sendEvent(res, { text });
          }
        }
      } catch (error) {
        const reason = controller.signal.aborted ? `${model} stopped responding` : error.message;
        if (receivedText) {
          sendEvent(res, { error: `The AI stream was interrupted (${reason}). Please try again.` });
          return;
        }
        lastError = reason;
        continue;
      } finally {
        clearTimeout(watchdog);
      }

      if (!receivedText) {
        lastError = 'The AI returned an empty response.';
        continue;
      }
      sendEvent(res, { done: true, model });
      return;
    }

    sendEvent(res, { error: `All AI models are busy right now. Please try again shortly. (${lastError})` });
  } finally {
    clearInterval(heartbeat);
    res.end();
  }
}
