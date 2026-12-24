# merone CivicEye

Footpath and accessibility intelligence as a static web app. No backend.

## Run and deploy
- Local: `python3 -m http.server 8000`, then open http://localhost:8000
- GitHub Pages: push these files, then Settings → Pages → deploy from branch.
- Vercel: import the repo, framework "Other", no build command.

Camera and GPS need HTTPS or localhost.

## Use a real model
Open Settings, turn off demo mode, and enter the model ID, version and publishable key.
Suggested class names: `Broken Tile`, `Minor Crack`, `Pothole`, `Open Manhole`, `Open Drain`, `Safe Walkway`.
Severity is matched from these names. Predictions under 40% confidence are ignored.

## Limits
- Demo detections are simulated, including on your own photos.
- "Dispatch" only changes the status locally. Wire it to a real civic API before relying on it.
- Inspection hours saved is an estimate: km / 2 km/h + 5 minutes per logged defect.
- Logs stay in this browser (latest 100).
- The API key is visible to anyone using that browser. Use only a publishable key.
- Pedestrian assist is a prototype, not a safety device. It checks about every 3 seconds and can miss hazards. Test with a sighted companion; never replace a cane or guide dog.
- Map: OpenFreeMap dark style by default. Add a CARTO key in Settings to use Dark Matter. Both need internet.
