export default async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const { html, siteName } = req.body;
  if (!html) {
    return res.status(400).json({ error: 'No HTML code provided to publish.' });
  }

  const vercelToken = process.env.VERCEL_TOKEN;
  if (!vercelToken) {
    return res.status(500).json({ error: 'Server missing VERCEL_TOKEN environment variable.' });
  }

  // Sanitize site name for a valid Vercel project/subdomain
  const cleanName = (siteName || `topgen-site-${Date.now()}`)
    .toLowerCase()
    .replace(/[^a-z0-9-]/g, '-')
    .slice(0, 40);

  try {
    const response = await fetch('https://vercel.com', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${vercelToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        name: cleanName,
        files: [
          {
            file: 'index.html',
            data: html,
          },
        ],
        projectSettings: {
          framework: null, // Treats it as a pure static HTML site
        },
      }),
    });

    const data = await response.json();

    if (!response.ok) {
      throw new Error(data.error?.message || 'Failed to deploy to Vercel');
    }

    // Return the live URL (data.url comes back without https://)
    return res.status(200).json({
      url: `https://${data.url}`,
      deploymentId: data.id,
    });
  } catch (error) {
    return res.status(500).json({ error: error.message });
  }
}
