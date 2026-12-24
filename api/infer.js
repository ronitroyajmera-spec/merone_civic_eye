// Vercel Serverless Function: POST /api/infer
export default async function handler(req, res) {
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ error: 'Method not allowed' });
  }

  try {
    const { model, version, api_key, image } = req.body || {};
    if (!model || !version || !api_key || !image) {
      return res.status(400).json({ error: 'model, version, api_key and image are required' });
    }

    const url = 'https://' + 'serverless' + '.roboflow.com/' +
      encodeURIComponent(model) + '/' + encodeURIComponent(version) +
      '?api_key=' + encodeURIComponent(api_key);

    const upstream = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: image // raw base64 string, no data: prefix
    });

    // Pass Roboflow's status and body through unchanged
    const text = await upstream.text();
    res.status(upstream.status);
    res.setHeader('Content-Type', upstream.headers.get('content-type') || 'application/json');
    return res.send(text);
  } catch (err) {
    // Log the message only, so the key never reaches the logs
    console.error('Inference proxy failed:', err.message);
    return res.status(502).json({ error: 'Could not reach the inference service' });
  }
}
