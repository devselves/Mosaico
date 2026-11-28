# Mosaico

ScamSOS with an ESP-Mosaico as its physical companion: the device sees, hears and senses, and the ScamSOS web app is the command centre with a live digital twin of it, a voice agent (Agora) and evidence cases (SekerinShotto). Team members sign in with their devself-team member code.

Status: the web app in `web/` is the unmodified Agora Next.js quickstart. The ScamSOS features are not built yet.

- [web/](web/): the ScamSOS web app (`cd web && pnpm install && pnpm dev`; credentials in `web/.env.local`, written by `agora project env write .env.local`)

- [docs/onboarding.md](docs/onboarding.md): start here: lanes, setup from a clean clone, how we work
- [docs/contracts.md](docs/contracts.md): the twin state, the API routes and the device routes both lanes build against
- [plan.md](plan.md): the idea, architecture, phases, risks and open questions
- [docs/sketches.md](docs/sketches.md): the notebook sketches and reference screenshots the plan came from
- [docs/device.md](docs/device.md): what the ESP-Mosaico and its ESP-Claw firmware expose

Secrets go in `.env.local`, which git ignores. The repository is public.
