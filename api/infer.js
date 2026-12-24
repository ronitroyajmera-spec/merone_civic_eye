export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Use POST' });
  try {
    const b = req.body || {};
    const id = String(b.model || '').trim().replace(/^\/+|\/+$/g, '');
    const ver = String(b.version || '').trim();
    const key = String(b.api_key || '').trim();
    const image = String(b.image || '').replace(/^data:[^,]*,/, '');
    if (!id || !key || !image) return res.status(400).json({ error: 'Model ID, API key and image are required' });

    const e = encodeURIComponent;
    const parts = id.split('/');
    const slug = parts[parts.length - 1];
    const main = 'https://serverless.roboflow.com/';
    const paths = [];
    // 1. Official form: workspace/model-slug
    if (parts.length === 2) paths.push(main + e(parts[0]) + '/' + e(slug));
    // 2. Legacy project/version, read from a slug like project-2-rfdetr-small-t1 (first training only)
    const m = slug.match(/^(.+)-(\d+)-[a-z].*-t1$/);
    if (m) paths.push(main + e(m[1]) + '/' + m[2]);
    // 3-5. Bare slug and versioned fallbacks
    paths.push(main + e(slug));
    if (ver) paths.push(main + e(slug) + '/' + e(ver), 'https://detect.roboflow.com/' + e(slug) + '/' + e(ver));

    let status = 502, body = '', tried = [];
    for (const path of paths) {
      const r = await fetch(path + '?api_key=' + e(key), {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: image
      });
      status = r.status;
      body = await r.text();
      tried.push(path.replace('https://', '') + ' → ' + status);
      if (r.ok) return res.status(200).json(JSON.parse(body));
      if (status !== 404 && status !== 405) break;
    }
    return res.status(status).json({ error: 'Roboflow error ' + status + ': ' + body.slice(0, 300), tried });
  } catch (err) {
    console.error(err.message);
    return res.status(502).json({ error: 'Proxy failed: could not get a valid reply from Roboflow' });
  }
}
