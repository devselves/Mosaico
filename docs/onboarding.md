# Onboarding

How to start working on Mosaico. Start with [plan.md](../plan.md) for the idea, then [contracts.md](contracts.md) for the interfaces between the two lanes.

## Lanes

- **Irfan: environment awareness and the Mac.** The device side (the Lua job on the ESP-Mosaico: posture, capture when a product is lifted, light, motion, compass, face, LEDs, battery), the radar feed, the local media processor, and the Obsidian notes. The GitHub issues labelled `lane:device` are this lane's tickets.
- **Shananth: web app and system.** The web app in `web/`: the shell, devself sign-in, the twin panel, the food log, Open Food Facts, Strava, diet progression, the orbit, suggestions, the voice agent and the API routes. The GitHub issues labelled `lane:web` are this lane's tickets.

The lanes meet at the twin state, the device Lua app and the local processor ([contracts.md](contracts.md), sections 1, 4 and 7). Everything in the web lane can be built in mock mode, without the device, the hotspot, the radar scanner or the SekerinShotto vault.

## Set up `web/` from a clean clone

Needs Node 22 or later and pnpm.

```bash
git clone https://github.com/devselves/Mosaico.git
cd Mosaico/web
pnpm install
cp env.local.example .env.local      # MOSAICO_MOCK=1 is already set
pnpm run lint && pnpm run typecheck && pnpm run verify:api && pnpm run build
pnpm dev                             # http://localhost:3000, mock twin at /api/twin
```

None of the commands above need any credentials. The voice agent does:

1. Install the Agora CLI and sign in with your own Agora account (`agora login`; install steps in [web/README.md](../web/README.md)).
2. `agora project use <your project>` then `agora project env write .env.local` (your App ID and certificate go into `.env.local`, which git ignores).
3. `web/.agora/project.json` records which Agora project the repo is bound to. Switching projects rewrites it: **do not commit that change.** Each of us binds to our own Agora project.
4. `pnpm run doctor` and `agora project doctor --deep` check the setup.

Ask Irfan for `DEVSELF_URL` and a devself member code when you reach the sign-in ticket, and for the Anthropic key arrangement when you reach the LLM ticket. Never commit any of them, and never paste them into an issue or pull request: the repository is public.

## Working agreement

- Take an issue, branch from `main` as `<type>/<issue number>-<short-description>` (types: `feat`, `fix`, `chore`, `docs`, `test`), for example `feat/3-devself-sign-in`.
- Open a pull request into `main` that says `Closes #<n>`. The other lane reviews before it merges. Nobody pushes straight to `main`.
- Commit messages follow the quickstart's conventions: `type: description` or `type(scope): description`, lowercase, present tense ([web/AGENTS.md](../web/AGENTS.md), Git Conventions).
- Before asking for review: `pnpm run lint`, `pnpm run typecheck`, `pnpm run verify:api`, `pnpm run build`, all passing.
- Keep the quickstart's rules: the RTC lifecycle patterns in [web/AGENTS.md](../web/AGENTS.md) and [web/docs/ai/L1/04_conventions.md](../web/docs/ai/L1/04_conventions.md) are there because breaking them breaks the call.
- A change to the twin state or a device route changes [contracts.md](contracts.md) and `web/lib/twin/types.ts` in the same pull request.

## What not to put in the repository

Credentials of any kind, the device's LAN address, the devself Worker address, member codes, real SekerinShotto notes or screenshots of them, and real Bluetooth addresses. Use mock data.
