# server/

The local media processor: reads images and audio on this Mac with SekerinShotto's extractor and answers over HTTP on localhost. Contract: [docs/contracts.md](../docs/contracts.md), section 7.

| File | What |
|---|---|
| `processor.py` | the HTTP service: `GET /v1/health`, `POST /v1/image`, `POST /v1/audio`. Whisper stays loaded through SekerinShotto's keep-warm helper (`python -m sekerinshotto.voice.hear`): about 0.9 s a clip instead of 4 to 7 s, for about 1.5 GB of memory while it runs. `PROCESSOR_ASR_WARM=0` loads it per clip instead. A helper that stops answering is killed and the clip is read the cold way |
| `tests/test_warm.py` | the warm Whisper client against stand-in helpers: answers, deadlines, a helper that dies or never starts |
| `nutrition.py` | reads kcal and serving size from nutrition label text (Malay and English labels) |
| `tests/test_nutrition.py` | parser checks, standard Python |
| `tests/test_processor.py` | end to end: starts the service, sends a rendered label and a rendered EAN-13 barcode, checks auth and clean-up |
| `claimcheck.py` | rates health claims in the owner's notes or in suggestions against Europe PMC reviews (contracts section 10); runs Claude through Claude Code, no API key |
| `tests/test_claimcheck.py`, `tests/claims_samples.json` | the checker with a fake model and a fake search; 5 sample texts for a live run |
| `brain.py` | Claude through Claude Code on this Mac, no API key: `POST /v1/ask` (text) and `POST /v1/food-photo` (dish and kcal range from a photo) |
| `talk.py` | talk to the Mosaico directly: tap, speak, it answers from its speaker (and looks through its camera when asked). The voice follows the reply's language: Amira (Malay) or Aaron (English), the Enhanced versions when installed; `MOSAICO_VOICE` forces one voice. When the answer ends in a question the device listens for the reply by itself (a tick, then one clip), up to 3 times in a row; silence there gets no answer. General answers keep the last few exchanges too, forgotten when the device's link changes |
| `inbox.py`, `tests/test_inbox.py` | optional, off unless `MOSAICO_INBOX=1`: direct talk also answers from the owner's saved notes (`sekerinshotto voice`, read-only) and finances (a fixed list of read-only `pan` commands, sentence built locally). The device has no login, so whoever taps it hears the answer: set `MOSAICO_OWNER` (the member's name in the web app) and `MOSAICO_SUMMARY_URL`, and it answers only while the device is linked to that member, refusing when the link cannot be read. The check is inside `vault_answer` and `finance_answer` (both take who is asking), so a second caller cannot skip it. Nothing from either source is logged |
| `obsidian_notes.py` | writes the owner's food log as linked place and food notes into an Obsidian vault (`Mosaico/`), dry run unless `--commit` |
| `tests/test_obsidian_notes.py` | dry run, write, idempotence, the person's own text kept, nothing outside `Mosaico/` touched |

## Run

It needs SekerinShotto installed as a uv tool (`uv tool install --editable '.[speech]'` in that repository), because it runs in that environment, which has the Apple Vision bindings and the Malay Whisper model. SekerinShotto is private, so only the Mac that has it can run this; everyone else uses the web app's mock mode.

```bash
export PROCESSOR_TOKEN=$(python3 -c "import secrets; print(secrets.token_urlsafe(24))")   # also put it in web/.env.local
~/.local/share/uv/tools/sekerinshotto/bin/python server/processor.py          # http://127.0.0.1:8787
python3 server/tests/test_nutrition.py
~/.local/share/uv/tools/sekerinshotto/bin/python server/tests/test_processor.py
```

## What it promises

- Listens on 127.0.0.1 only, answers only requests with `Authorization: Bearer $PROCESSOR_TOKEN` and a localhost `Host` header, and never answers CORS preflights, so a web page in a browser cannot reach it.
- Stateless: each upload goes to a private temporary folder that is deleted when the request ends. Nothing is written to SekerinShotto's vault. It makes no network calls of its own.
- One heavy job at a time.

## Measured on this Mac (2026-11-28)

| Input | Result | Time |
|---|---|---|
| Rendered nutrition label (PNG) | kcal 430 per 100 g, 120 per serving, serving 28 g | about 0.4 s (1.5 s on the first call) |
| Real can photo (Nescafé, [demo-foods.md](../docs/demo-foods.md)) | barcode `9556001047175`; 37 kcal per 100 ml, 89 per serving, consistent (read by table rows; on the full-size photo the kJ row covered an OCR misread) | under 1 s |
| Rendered EAN-13 barcode | the 13 digits | under 1 s |
| Device camera photo, no text | `status: empty` | 0.4 s |
| Spoken note (macOS `say`, 3 s) | "I had nasi lemak and taterik for breakfast." | 10.6 s: the speech model loads on every request |

Not tried yet: a real product photographed by the device camera (the phone photos above are sharper). A barcode read by OCR or Vision can still be wrong, so the web app should show the product it found and let the person correct it.
