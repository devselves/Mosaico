This project uses AGENTS.md instead of a CLAUDE.md file.

Please see @AGENTS.md in this same directory and treat its content as the primary reference for this project.

<!-- agora-cli:agent-rules:start -->
<!-- This block is managed by `agora init --add-agent-rules <target>`. Edits inside the block will be overwritten on the next run; lines outside the markers are preserved. -->
# Agora CLI Agent Rules

- Use `agora --help --all --json` or `agora introspect --json` for command discovery.
- Prefer `--json` for commands whose output you need to parse.
- Set `AGORA_HOME` to an isolated temporary directory in CI or multi-agent runs.
- Use explicit `--project <id-or-name>` when working outside a bound quickstart.
- Run `agora project doctor --json` before assuming a project is ready.
- Do not parse pretty output; it is for humans.
- Do not print App Certificates, session tokens, or `.env` secret values.
<!-- agora-cli:agent-rules:end -->
