# Extension Framework API (2.x)

Reference for extension authors and for anyone (or any AI) changing an extension built on the framework. Every function's JSDoc in `src/` is the final word; this page says what exists, how the pieces fit, and the rules that come with them.

## Loading

Copy `loader.js` unchanged into your extension's root folder. It's the only framework code that is copied, because it runs before the framework exists.

```js
import { loadFramework } from './loader.js';
const fw = await loadFramework({ major: 2 }); // throws an Error whose message tells the user what to install or update
```

- The framework registers itself as `globalThis.STFramework` and fires `stframework:ready` on `document`.
- If several copies are installed, the newest with the same major version wins, stylesheets included.
- An extension declares the one major version it's written for. Features added in later minor versions may be used freely within the major.
- Keep the framework object in a small `fw.js` module (`setFramework(fw)`, `fw()`), because your other modules can't import the framework statically (its folder name is up to the user). Every extension in this family does that.
- Call `fw.register(ext, { displayName })` once. It returns `{ ext, notify, setting(key) }`; the display name titles your toasts.

`ext` is your extension's stable id (for example `'UniversalGenerator'`, `'Toolbox'`, `'RPG Kit'`, `'UIAdditions'`). Settings, window places, toasts, requests and per-chat data are all kept per `ext`.

`fw.VERSION` is the framework version; `fw.MODULES` lists each module's own version (core, ui, generation, context, store, tts, picture).

## Module overview

| Namespace | Purpose |
|---|---|
| `fw.dom` | Element builders, reasoning box, Answer now button |
| `fw.dialogs` | Dialog roots, headers, popups as framework windows, standard dialogs |
| `fw.windows` | Moving and resizing windows and panels |
| `fw.settings` | Shared and per-extension settings, the drawer and its controls, per-device values |
| `fw.toast` | Notifications |
| `fw.errors` | Plain-language error sentences and error tests |
| `fw.generation` | Sending requests (focused and "in the story"), reasoning handling, stop registry |
| `fw.hooks` | Prompt hooks and "in the story" runs |
| `fw.turns` | Which extension handles a character's turn |
| `fw.services` | Features one extension offers to others |
| `fw.context` | The "Context sent to the AI" panel and context building |
| `fw.tokens` | Token counting and the context budget |
| `fw.templates` | Prompt templates and the prompt editor |
| `fw.generationDialog` | Generate → review → confirm dialog |
| `fw.parse` | Reading model output |
| `fw.store` | Multi-device storage files |
| `fw.chat` | Per-chat data and dialog memory |
| `fw.tts` | Read aloud |
| `fw.entry` | Input bar buttons, dock bars, wand items, slash commands, character actions |
| `fw.undo` | A shared "undo last" registry |
| `fw.data` | Character cards and lorebooks |
| `fw.files` | JSON export and import |
| `fw.picture` | Image prompts, drawing, the picture workbench |
| `fw.util` | Small helpers |

## fw.dom

`el(tag, props, children)` and `h(tag, props, ...children)` build elements. Text always goes in as text; there is no `html` option. Props: `class` (string or array), `text`, `title`, `attrs`, `dataset`, `on*` handlers, and any other key set as an attribute.

Form helpers: `button(label, { icon, onClick, title, kind, disabled, iconOnly })`, `field(label, input, { hint, inline })` → `{ wrap, input }`, `textInput`, `textArea`, `checkbox(label, checked, onChange, { hint })` → `{ wrap, input }`, `select`, `section(title, children, { open })` → `{ details }`, `liveRegion`, `icon(name)`, `copyText(text)`, `makeKeyboardAccessible(node, onActivate)`.

`reasoningBox({ label, className })` → `{ el, text, set(text), clear(), track(r), listen(fn) }`. Hidden until there's reasoning, always starts collapsed, follows new text while open. `listen(fn)` returns an `onReasoning` handler that fills the box and passes reports on to `fn`. Call `clear()` at the start of each run.

`answerNowButton({ className, iconOnly })` → `{ el, track(r), hide(), listen(fn) }`. Shown only while a `'thinking'` report carries `answerNow`.

## fw.dialogs

- `makeRoot(ext, className)`: a container in which everything is sized in em from the extension's interface size and the framework's styles apply. Put every window's content in one.
- `dialogHeader(title, ...extra)`: the full-width header bar. A leading `<h3>` in a window's root is promoted to one automatically.
- `showPopup(popup, { ext, kind, closable })`: shows a SillyTavern `Popup` as a framework window (header with ×, moved and resized, place remembered per `ext:kind` on this device). A bottom "Close" button is removed (the × replaces it).
- `openShell(...)`: a large non-modal window with header, body and footer (generator windows).
- `confirm(ext, title, text, { okButton, cancelButton, danger })`, `ask`, `info`, `form`, `promptPreview`, `scaleControls`.

**Rules:** name buttons with verbs ("Delete", "Generate"); Cancel last; `danger: true` buttons never take Enter. A window with a top bar closes with the × in it, never with a separate Close button at the bottom; bottom buttons are for actions.

## fw.windows

`makeWindowControls(node, { ext, kind, dragArea, grip, keyTarget, resize, resizeWhen, panel, min })` → `{ refresh(), hasPlace(), reset() }`.

- A window with a top bar (`dragArea`) moves by it and gets no grip; only a window without one gets the small grip at the top right.
- Arrow keys move it while its header has focus (Shift for bigger steps); Home or a double-click resets it.
- `panel: true` is for non-modal panels over the chat (UI Additions' group and lorebook panels): no visible grip, `resize: 'small'` shows a small resize grip only while `resizeWhen()` is true, and panels come to the front when clicked.
- Moves are applied at most once per frame; a window is measured once per drag.
- Places and sizes are per device (`settings.windowGeometry`), and windows are kept on screen when the browser resizes.

Also `bringToFront(node)` and `keepOnScreen(node)`.

## fw.settings

Shared settings, with framework defaults and per-extension values:

| Key | Default | Notes |
|---|---|---|
| `scale` | 1 | Interface size, **per device** |
| `reasoningMode` | `'off'` | `'off'` (off where possible), `'low'`, `'chat'` (same as chat) |
| `profileId` | `''` | Connection: `''` = current, else a Chat Completion profile id |
| `reviewBeforePosting` | true | |
| `reasoningExtra` | 400 | Extra tokens for reasoning |
| `reasoningContinues` | 0 | Continue unfinished reasoning (no upper limit) |
| `retryAfterReasoning` | true | |
| `reasoningCutoff` | 15 | Retry when little room is left after reasoning (%) |

- `get(ext, key)`: the extension's own value, else the framework default. `get(null, key)` is the default (chat replies use the defaults).
- `set(ext, key, value)`; `value === undefined` goes back to following the default. `usesDefault(ext, key)`, `getDefault(key)`, `setDefault(key, value)`.
- `REASONING_KEYS` lists the reasoning keys an extension can override.
- Framework-only settings: `getGlobal(key)`, `setGlobal(key, value)`: toast scale, "Also for chat messages" (`chatReasoningRetry`), the stall settings, dock and input order, remembered JSON-mode refusals.
- Per device: `windowGeometry(id)`, `setWindowGeometry(id, patch)`, `resetWindowGeometry(prefix)`, `deviceValue(key, fallback)`, `setDeviceValue(key, value)`.
- `onSettingsChanged(fn)` → unsubscribe; `fn({ ext, key })`. Also fired as `stframework:settings` on `document`.
- Only what the user changed is stored, so improved defaults reach everyone who never changed them.

Drawer building (`settings-ui.js`): `settingsColumn()`, `drawer(id, title)` (a SillyTavern inline drawer in the left column), `overrideControls(ext, keys, { hints })` (each setting with "Use framework default"), `reasoningControls(ext)` (the standard Reasoning group, short labels, pointing to the framework drawer for explanations).

## fw.toast

`toast(ext, type, message, { title, button })` with type `info` (3 s), `success` (2 s), `warning` (5 s) or `error` (8 s, never shorter), all scaled by the user's slider (0 = none, except errors). `progress(ext, message)` → `{ update(text), done() }` stays until done. `notifier(ext)` gives `{ info, success, warning, error, progress }` bound to the extension.

**Rule:** use a status line when the user is looking at the window that's working; a toast only when it's closed or the work is in the background. Errors are always toasts too.

## fw.errors

`explainError(err)` and `errorMessage(err)`: a plain sentence for refusals, context too long, no connection, rate limits and stops. Tests: `isAbort`, `isContextTooLong`, `isRequestRefused`, `isRateLimited`, `isNoConnection`.

## fw.generation

Two ways to send:

- **Focused** (`send`): your own message list, with the context you chose.
- **In the story** (`sendInStory`): SillyTavern's full roleplay prompt (preset, cards, persona, world info, Author's Note, history) with your prompt last.

### send(messages, options) → { text, aborted, reasoning }

Options: `ext` (required), `maxTokens` (a minimum; the user's Response length wins if larger), `onUpdate(text)` (the answer so far, reasoning removed, at most 10 times a second), `onReasoning(report)`, `signal`, `inChat` (SillyTavern's Stop stops it too), `label`, `profileId`, `reasoning` (`'off' | 'low' | 'chat'`), `json` (a json_schema or `true`; a refusing connection is retried without and remembered), `effort` (an explicit reasoning effort), `reasoningCap`, `reasoningRoom`, `continueFrom`, `continueMessages`, `retryMessages`, `shortAnswer`, `continues`, `retry`.

It handles Chat Completion and Text Completion, streaming, connection profiles, the reasoning setting and extra room, the strict message layout (from the start for Z.ai, and once after a 400 refusal on SillyTavern's own Chat Completion connection), stalls, continues, the retry and the short-output cutoff.

`onReasoning` reports:

| phase | Meaning |
|---|---|
| `thinking` | `{ words, text }`: all reasoning so far, continues included. Carries `answerNow()` while answerable. |
| `writing` | The answer has started. |
| `continue` | `{ attempt, of, text }`: asking the model to carry on reasoning. |
| `retry` | Asked again with reasoning off. `reason`: `'stall'`, `'cutoff'` or `'answerNow'`. |
| `waiting` | `{ seconds }`: no data for that long (after 15 s). |

`sendText(messages, options)` resolves to the text and throws an `AbortError` with `partial` when stopped.

**Order of rescue steps** when a model reasons without answering: continues first (if set), then the retry with reasoning off and all the reasoning. Continues stop early when one brings nothing new or the next request wouldn't fit the Max context. A feature's own reasoning cap used up goes straight to the retry. The cutoff (streaming only, checked once when the answer starts) goes straight to the retry. `shortAnswer: true` is exempt from the cutoff.

**Answer now:** `answerNow({ id, ext })` answers what is thinking (chat replies first, then all); `thinkingRequests({ ext, inChat })`; `setThinking(id, entry)` is used by the sender and the chat-reply watcher. `stframework:thinking` fires when the set changes.

**Stop registry:** `runningRequests(ext)`, `stopRequests({ id, ext })`. SillyTavern's Stop aborts only requests sent with `inChat: true`. Never emit SillyTavern's stop event yourself.

Helpers: `getChatCompletionProfiles`, `isStreamingEnabled`, `getMaxContext`, `getUserResponseLength`, `stripReasoning`, `inlineReasoning`, `reasoningStatus(report)`, `continueText(report)`, `retryText(report)`, `reasoningTokens`, `cutoffShare`, `cutoffReached`, `messagesAfterReasoning`, `messagesContinuingReasoning`, `strictLayout`, `needsStrictLayout`, `refusedError`, `throttleUpdates`. Errors: `GenerationError`, `StallError`.

### sendInStory(prompt, options) → { text, aborted, reasoning }

Options: `ext`, `role` (`'system' | 'user' | 'assistant'`), `responseLength`, `generateOptions`, `onUpdate`, `onReasoning`, `signal`, `reasoning`, `inChat`, `label`, `continues`, `shortAnswer`, `before`.

- The prompt is SillyTavern's quiet instruction; a priority-0 prompt hook gives it the role asked for and claims it.
- On Chat Completion, SillyTavern builds the prompt in a dry run (`capturePrompt`) and `send` sends it on SillyTavern's own connection, so reasoning is shown and can be continued. Text Completion (or a failed capture) uses SillyTavern's quiet generation, which removes the reasoning.
- `before: index` leaves chat messages from that index on out of the prompt (they're marked hidden only while SillyTavern builds the prompt, and restored on `GENERATE_AFTER_DATA` or when done). Use it when regenerating an older message, so it is rewritten from the chat as it was.
- `sendInStoryText` resolves to the text (throws `AbortError` with `partial`).

### Chat replies

`chat-retry.js` (installed by the framework) applies the reasoning rescue to SillyTavern's own replies when **Also for chat messages** is on, and Answer now always. It keeps each reply's outgoing prompt (a last-priority prompt hook), runs inside `MESSAGE_RECEIVED` (which SillyTavern awaits before drawing the message and before a group's next member), streams the answer into the message and its swipe, adds new thinking to `extra.reasoning`, keeps SillyTavern's Stop button shown, and keeps `extra.reasoning_duration` counting until the answer starts. The cutoff and Answer now stop SillyTavern's stream with `streamingProcessor.onStopStreaming()` (which finishes the message normally) rather than its Stop.

## fw.hooks

- `addPromptHook({ ext, priority, fn(api, data) })` → remove. Runs on `CHAT_COMPLETION_PROMPT_READY` in a fixed order (priority, then extension name). `api.messages`, `api.dryRun`, `api.run` (the story run), `api.claim(m)`, `api.claimedBy(m)`, `api.mayChange(m)`. **Rule:** never listen to `CHAT_COMPLETION_PROMPT_READY` yourself to change the prompt, and never change a message another extension claimed.
- `beginStoryRun({ ext, tool, about, spokenAs, postedAs })` → `{ end() }`; `currentRun()`; `runIsAbout(kind, id)`. An "in the story" request says who it's about so other extensions can decide what to add (RPG Kit includes "Only on my turn" sheets when the run is about that character or persona). A run is about its subject, the persona when spoken as the user, and whoever it's posted as.

## fw.turns

Who handles a character's turn when two extensions could.

- `setResponder(ext, test(avatar) → boolean)` → remove. An extension that replaces a character's replies (the Toolbox's Tool Response) registers a test.
- `responderFor(avatar, { except })` → the responding extension, or null. Extensions that act on a character's turns by themselves (RPG Kit's automatic picks) ask first and stand aside.
- `claimTurn(avatar, ext)` → release. An extension that starts a character's reply at the user's request (RPG Kit's Pick for me and actions) claims the turn while it runs; claims nest. Release in a `finally`.
- `claimedBy(avatar)` → the claiming extension, or null. Responders check it and stand aside for that reply.

## fw.services

One extension offers a feature to others without either importing the other's files.

- `provide(name, api, { ext })` → withdraw.
- `service(name)` → the API, or null when nobody offers it (grey out what needs it and say why).
- `onService(name, fn)` → stop; `fn(api)` runs when it's offered (at once if it already is).

Known services:

| Name | Provider | API |
|---|---|---|
| `lorebookCovers` | UI Additions | `get(book)` → URL or `''`; `set(book, url \| null)`; `upload()` → URL or null; `chooseExisting()` → URL or null; `generate({ title, workKey, heading, books, messages, messagesLabel })` → URL or null (opens the cover generator; `messages` is an async function returning `[{ name, text }]` for the context panel's message slider) |

## fw.context

The "Context sent to the AI" panel and the context it builds.

- `contextPanel({ ext, options, estimate, related, entityParts, hideEntities, inScene, owner, chatSource, onChange, … })`: lorebook chips (click a chip to choose entries; the × only removes), characters and personas with their cards (and extra per-person parts such as RPG Kit's sheet), recent messages with a slider, connection, and a token estimate. `owner: { kind, value }` lists the person the feature works on first. `chatSource: { label, messages }` replaces "Current chat" with other messages.
- `related`: features about the current chat (Toolbox tools, RPG Kit generation) default to constant entries plus entries the recent chat would trigger; others (UniversalGenerator, Start Scenario, covers) to constant entries only. Picks are stored as changes from the default (`{ on, off }`), and hand-ticked entries are trimmed last.
- `contextSections(options, { related, chatSource, parts })`, `renderContext(sections, budget)` → `{ text, trimmed }`, `describeTrimmed(trimmed)`.
- Also: `DEFAULT_CONTEXT`, `normalizeContextOptions`, `currentPersona`, `hasOpenChat`, `lorebookNames`, `getCleanChatMessages`, `characterCard`, `personaCard`, `boundLorebooks`, `entryTitle`, `loadEntries`, `matchingDefaults`, `entryTriggers`, `chatScanner`, `defaultStatus`, `isPicked`, `lorebookItems`, `entityPicker`, `entryPicker`, `connectionSelect`, `bookChip`.

"Would trigger" means keyword and secondary-key matches against the recent chat within the lorebook's scan depth, honouring case and whole-word settings; no probability, groups, timed effects or recursion. "Always active" (UI Additions' lorebook panel) means Constant, or a primary keyword that is a match-anything regex with no secondary keys, no delay until recursion, and no probability below 100 %.

## fw.tokens

`estimateTokens(text)`, `countTokens(text)` (SillyTavern's tokenizer when available, else characters / 3.5), `answerRoom(responseTokens, { ext })`, `marginTokens(max)`, `contextBudget(responseTokens, { ext, overhead })`.

**Rule (no artificial limits):** room for context = Max context − answer room (the response length asked for or the user's own Response length, whichever is larger, plus reasoning room) − the rest of the request − a margin (3 % of Max context, at least 200). Nothing is trimmed while everything fits. Don't add other caps.

## fw.templates and fw.generationDialog

`fillParts`, `fillTemplate` (`{{name}}` placeholders; SillyTavern's macros such as `{{char}}` and `{{user}}` are left alone; names in `RESERVED` can't be used), `composeMessages`, `plainPrompt`, `promptEditor(ext, { built, store, help, note })`. A stored template of `null` means "the current default", so improvements reach users who never edited it.

`generationDialog(ext, { title, state, renderInputs, build, parse, fields, confirmLabel, promptStore, promptKey, voice, … })`: generate → review → confirm, with Regenerate, Revise with guidance (`DEFAULT_GUIDANCE`), Preview prompt, Edit prompt, Read aloud, the reasoning box and Answer now; streams into an editable box; a stop keeps the text.

## fw.parse

`parseTagged`, `parsePlain`, `parseJsonLoose` (repairs comments, trailing or missing commas, curly quotes, unquoted keys), `stripReasoning`, `stripFences`, `stripSpeechSection`.

## fw.store

Storage that survives several devices. SillyTavern's settings file is saved whole by whichever browser saves last; a store is its own file in the user's files folder, merged record by record.

`openStore({ file, ext, seed })` → `{ ready, isReady(), get(collection, key), set(collection, key, value), remove(collection, key), all(collection), info(collection, key), backup(collection, key), restoreBackup(collection, key), refresh(), flush(), onChanged(fn) }`. Newest change wins, deletions are remembered, and a value another device changed after this one last saw it is kept as a backup. `seed()` gives the starting data when the file doesn't exist yet. `DEVICE` is this browser's `{ id, name }`. Also `emptyStore`, `sanitizeStore`, `mergeStores`.

## fw.chat

`hasChat()`, `chatData(ext, { create })` (the extension's namespace in the chat metadata), `saveChatData()`, `dialogMemory(ext, dialog, { perChat })`: fields marked per-chat are kept in the chat and never cleared by finishing or cancelling; other fields of a cancelled dialog come back on reopening until it's run or cleared.

## fw.tts

`speak(text, { ext, voice, source })`, `stop()`, `isReading()`, `nowReading()`, `readAloudButton(getText, options)`, `createPlayer()` (the small inline strip), `registerPlayer({ name } | null)` (a full player bar; UI Additions' TTS player bar registers and the inline strip hides), `hasFullPlayer()`, `voiceNames()`, `resolveVoice`, `DEFAULT_VOICE`. Read-aloud requests fire `stframework:tts-speak` with their source, so the player bar can label them.

## fw.entry

- `addInputButton({ ext, id, priority, element, label })` → remove. The slot right of the wand, in priority order (lower = further left), not load order. In use: RPG Actions 20, Answer now 30, Toolbox 40, Separate Continue 60.
- `addDockBar({ ext, id, priority, element, label })` → remove. Bars above the chat input (lower = higher). In use: TTS player bar 50, RPG Kit overlay 60. The user can reorder and hide them.
- `addWandItem({ id, label, icon, onClick })`.
- `registerCommand(ext, props)` (refuses a name that's taken), `isCommandTaken(name)`.
- `answerNowAnywhere()`, `answerNowInputButton()`.
- Character actions: `addCharacterAction({ ext, id, icon, label, priority, state(avatar) → { configured, on, title }, onClick(avatar) })` puts a button on every character in SillyTavern's group member list and character editor; `characterActionButtons(avatar, { className, tag, label })` for an extension's own lists (they redraw on `stframework:character-actions`); `refreshCharacterActions()` after a state change. Buttons are dim (not set up), normal (set up) or accent and pressed (on).

## fw.undo

`registerUndo(ext, { describe, at, undo })`, `lastAction()`, `undoLast()` (also `/ext-undo`), `offerUndo(ext, message)` (a toast with an Undo button).

## fw.data

`characterIndex`, `getCharacter`, `readCard`, `mergeCard`, `writeExtensionField(avatar, key, value)` (doesn't need the character selected), `lorebookNames`, `loadLorebook`, `saveLorebook`, `addLoreEntry`, `updateLoreEntry`.

## fw.files

`downloadJson(name, { kind, version, data })`, `downloadText`, `readJsonFile(file, { kind })`, `pickJsonFile({ kind })`. Files carry a `kind` header, so a file from one extension is refused clearly by another.

## fw.picture

Image prompts in two stages and drawing with SillyTavern's Image Generation extension. `core.js` holds the prompt rules; `workbench.js` the window; `DESIGN.md` the rules every picture window keeps.

- Choices: `FORMAT_CHOICES` (natural sentences or tags), `FRAMING_CHOICES`, `ART_STYLES` (a fixed line added when drawing, never written by the AI: `styleLine`, `applyStyle`), `FILTERS` (how the prompt is written: `filterText`), `ASPECT_CHOICES`.
- Lengths: the description gets the word target (85–115 %); the image prompt gets `PROMPT_RATIO` (1.25) times it. Without a target the description is 150–250 words (`DEFAULT_DESCRIPTION_WORDS`). `stageLengths`, `descriptionLengthText`, `promptLengthText`.
- Requests: `buildDescriptionMessages`, `buildConversionMessages`, `describeImage`, `convertDescription`, `writeImagePrompt` (both stages). They go through `fw.generation` as the given `ext` unless the host passes its own `send`.
- Drawing: `imageGenerationAvailable()`, `imageOptionsSupported()`, `sizeFor`, `imageArgs({ aspect, framing, steps, cfg, seed })`, `drawImage(prompt, args)` → URL (quiet `/imagine`, nothing posted), `withNewSeed`, `cleanImagePrompt`, `filePath(url)`.
- `createWorkbench({ ext, idPrefix, send, describe, convertOptions, styleOptions, drawArgs, postLabel, postIcon, onPost, initial, onChange, drawnMessage, actions, labels, … })`: the single-window workbench (Generate, Regenerate, New prompt, Answer now, the reasoning box per stage, the collapsed description with Convert again, the editable prompt, Draw picture / Draw again, Post).

`src/picture/core.js` is maintained by hand by the project owner for image quality. Change it only when asked; keep its comments accurate.

## fw.util

`LOG`, `domId`, `uid`, `debounce`, `throttle`, `clamp`, `countWords`, `formatNumber`, `sleep`, `escapeHtml`, `splitList`, `toBase64`, `readFileAsDataUrl`, `readFileAsText`, `dataUrlToBlob`, `majorOf`, `newer`, `local` (safe `localStorage` get/set).

## Styles

`framework.css` defines the design tokens on `:root`, mapped to SillyTavern's theme: `--stf-accent`, `--stf-border`, `--stf-text`, `--stf-muted`, `--stf-surface` (opaque, for dialogs), `--stf-surface-raised`, `--stf-overlay` and `--stf-overlay-blur` (translucent, for things over the chat), `--stf-gap` (0.6em), `--stf-radius`, `--stf-danger`, `--stf-success`. Framework classes start with `stf-`. Build on SillyTavern's own classes (`menu_button`, `text_pole`, `checkbox_label`, `inline-drawer`) so everything follows the user's theme. Each extension's stylesheet maps its own short names (`--ug-*`, `--tb-*`, `--uia-*`…) to these tokens.

## Events

| Event (on `document`) | When |
|---|---|
| `stframework:ready` | The framework registered (detail: the framework) |
| `stframework:settings` | A setting changed (detail: `{ ext, key }`) |
| `stframework:thinking` | The set of requests that can be answered now changed |
| `stframework:tts-speak` | An extension asked to read something aloud |
| `stframework:character-actions` | Character action buttons should redraw |
