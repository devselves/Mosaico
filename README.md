# Mosaico

A diet and health companion. The ESP-Mosaico goes shopping: lift a product and it reads the barcode or label and shows the kcal. At home the web app is the command centre: a live digital twin of the device, diet progression, Strava activity, the orbit of places you keep going to, suggestions from your habits, and a voice agent (Agora). Team members sign in with their devself-team member code. "Mosaico" is the working name.

Status: the web app in `web/` is the Agora Next.js quickstart with a mock twin route; the device lane is in its spike. The story changed from scam checking (ScamSOS) to diet and health on 2026-11-28.

- [web/](web/): the web app (`cd web && pnpm install && pnpm dev`; credentials in `web/.env.local`, written by `agora project env write .env.local`)

- [docs/onboarding.md](docs/onboarding.md): start here: lanes, setup from a clean clone, how we work
- [docs/contracts.md](docs/contracts.md): the twin state, the API routes and the device routes both lanes build against
- [plan.md](plan.md): the idea, architecture, phases, risks and open questions
- [docs/demo-foods.md](docs/demo-foods.md): real food items for the diet demo, with what the label says and what the tools read
- [docs/sketches.md](docs/sketches.md): the notebook sketches and reference screenshots the plan came from
- [docs/device.md](docs/device.md): what the ESP-Mosaico and its ESP-Claw firmware expose
- [device/cad/](device/cad/): a parametric 3D model of the ESP-Mosaico with its camera and interaction modules, the reference body for the case

Secrets go in `.env.local`, which git ignores. The repository is public.
