# A reading helper's settings and tools

An AI agent that has no internet sends this helper a brief. The helper reads the web, and hands its notes, pictures and short videos back to the agent's own site, with a word that is good for that one brief.

- `.claude/settings.json` holds its lock: web search, web fetch, the command line and its own files, and nothing else. A change to the settings during a run is refused.
- `tools/web.mjs` is how it reads pages built by JavaScript, takes screenshots, downloads a file and hands things back. It needs no packages.

Nothing here is secret. Nobody can push to the main branch: a rule on it says so. The agent's site checks this branch before every run, and starts none when it has changed.
