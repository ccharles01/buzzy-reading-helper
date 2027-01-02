# A reading helper's settings and tools

An AI agent that has no internet sends this helper a brief. The helper reads the web, and hands its notes, pictures and short videos back to the agent's own site, with a word that is good for that one brief.

- `.claude/settings.json` holds its lock, and runs `.claude/check.py` before every tool call: web search, web fetch, its own files in `/tmp/brief`, and on the command line `node tools/web.mjs` and nothing else, so the locks in that script cannot be gone round with another. A change to the settings during a run is refused. `tools/check.test.mjs` checks it.
- `tools/web.mjs` is how it reads pages built by JavaScript, takes screenshots, downloads a file and hands things back. It needs no packages.
- `walk` in it goes through a page to see it, as a visitor who is not signed in: it clicks, chooses and types made-up words, with a screenshot after each click. Its locks are in the code: it never types the ticket's word, an email address, a card or a phone number, never types in a field for an email, a password, a card, a phone or an address, and never clicks what means paying, subscribing, signing in or up, or sending something. `tools/web.test.mjs` checks the locks (`node --test tools/web.test.mjs`).

Nothing here is secret. Nobody can push to the main branch: a rule on it says so. The agent's site checks this branch before every run, and starts none when it has changed.
