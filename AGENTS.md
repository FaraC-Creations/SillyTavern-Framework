# Notes for AI assistants and contributors

Before changing this extension, read:

1. `architecture-and-rules.md`: the five extensions, the binding rules (windows, settings, generation, stop, context, turns, services), and how to deliver.
2. `extension-internals.md`: each extension's files, data shapes, storage keys and integration points.
3. `framework-api.md` (also `SillyTavern-Framework/docs/API.md`): every framework function.
4. `gotchas-and-testing.md`: SillyTavern internals relied on, easy mistakes, how to test.

These live in the project's documentation (the claude.ai Project "SillyTavern Extension Framework").

In short: use the Extension Framework for anything another extension also does; never depend on another non-framework extension being installed; keep comments accurate and free of version history; put changes in `CHANGELOG.md`; keep `README.md` for new users.
