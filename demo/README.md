# Showcase materials

What was used to present Vibe-sec on 3 December 2026, kept as a record.

| Path | What it is |
| --- | --- |
| `explainer/index.html` | The explainer page (diagrams load from a CDN) |
| `stage/` | The demo control page (`panel.mjs`, `panel.html`) and helper scripts. It starts a throwaway audience change on a playground repo and opens the prefilled review form |
| `deep-security/` | The Deep Security live harness: Docker Compose stack for the attack agent, the two target apps, and `run.sh` |
| `results/scorecards/` | Repeated-run scorecards, plain model review vs Vibe-sec |
| `results/deep-security/` | Reports from four live Deep Security runs |
| `showcase-final.md`, `showcase-2026-11-24.md` | Presenter notes, including caveats |

The scripts are **kept as used**, so they contain machine-specific paths and a pinned worker image digest from the author's setup. Treat them as working examples to adapt, not a one-command install.

Secrets are not included. The Deep Security harness expects a model API key in `deep-security/.env` (`LLM_SERVER_KEY=`) and an agent API token in `deep-security/secrets/api-token`; both are git-ignored. Raw run logs and run summaries are not included, only the readable reports and scorecards.
