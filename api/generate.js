const rateLimitMap = new Map();
const LIMIT = 5;
const WINDOW_MS = 60 * 1000;
const MODELS = ['gemini-3.8-flash', 'gemini-flash-latest', 'gemini-3.5-flash'];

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

  const body = JSON.stringify({
    system_instruction: {
      parts: [{
        text: "You are TopGen Ai, an expert web developer. Return ONLY raw, valid, self-contained HTML5 code using Tailwind CSS via CDN (<script src='https://cdn.tailwindcss.com'></script>) and vanilla JS if needed. Include modern responsive design, realistic placeholder content, and clean visual hierarchy. Do NOT wrap your output in markdown code blocks (no ```html) and do NOT include any conversational text."
      }]
    },
    contents: [{ parts: [{ text: prompt }] }]
  });

  let lastError = 'AI API error';
  for (const model of MODELS) {
    try {
      const response = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
          body
        }
      );

      const data = await response.json();
      if (!response.ok) {
        lastError = data.error?.message || 'AI API error';
        // Overloaded, rate-limited, or retired models are worth retrying on the next one.
        if ([404, 429, 500, 503].includes(response.status)) continue;
        return res.status(502).json({ error: lastError });
      }

      const htmlCode = data.candidates?.[0]?.content?.parts?.[0]?.text || "";
      if (!htmlCode) {
        lastError = 'The AI returned an empty response.';
        continue;
      }
      return res.status(200).json({ html: htmlCode, model });
    } catch (error) {
      lastError = error.message;
    }
  }

  return res.status(503).json({ error: `All AI models are busy right now. Please try again shortly. (${lastError})` });
}
