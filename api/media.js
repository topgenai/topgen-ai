export default async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const { mode, prompt, image } = req.body;
  const apiKey = process.env.GEMINI_API_KEY;

  if (!apiKey) {
    return res.status(500).json({ error: 'Missing GEMINI_API_KEY in environment variables.' });
  }
  if (!prompt) {
    return res.status(400).json({ error: 'Prompt is required.' });
  }

  try {
    // 1. TEXT-TO-IMAGE (Imagen 3)
    if (mode === 't2i') {
      const response = await fetch(
        `https://googleapis.com{apiKey}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            instances: [{ prompt }],
            parameters: { sampleCount: 1 }
          })
        }
      );
      const data = await response.json();
      if (!response.ok) throw new Error(data.error?.message || 'Image generation failed');

      const base64 = data.predictions?.[0]?.bytesBase64Encoded;
      if (!base64) throw new Error('No image returned from API');
      return res.status(200).json({ mediaUrl: `data:image/png;base64,${base64}` });
    }

    // 2. IMAGE-TO-IMAGE (Gemini 2.5 Flash Image Editing)
    if (mode === 'i2i') {
      if (!image) return res.status(400).json({ error: 'Reference image is required.' });
      const cleanBase64 = image.replace(/^data:image\/\w+;base64,/, '');

      const response = await fetch(
        `https://googleapis.com{apiKey}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            contents: [{
              parts: [
                { text: prompt },
                { inlineData: { mimeType: 'image/jpeg', data: cleanBase64 } }
              ]
            }]
          })
        }
      );
      const data = await response.json();
      if (!response.ok) throw new Error(data.error?.message || 'Image editing failed');

      const imgPart = data.candidates?.[0]?.content?.parts?.find(p => p.inlineData);
      if (!imgPart) throw new Error('Model did not return an edited image');
      return res.status(200).json({
        mediaUrl: `data:${imgPart.inlineData.mimeType};base64,${imgPart.inlineData.data}`
      });
    }

    // 3. IMAGE-TO-VIDEO Placeholder
    if (mode === 'i2v') {
      return res.status(501).json({
        error: 'Video generation takes 60+ seconds and requires an async polling setup so Vercel does not time out.'
      });
    }

    return res.status(400).json({ error: 'Invalid mode selected.' });
  } catch (error) {
    return res.status(500).json({ error: error.message });
  }
}
