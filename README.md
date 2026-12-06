# Extension Framework for SillyTavern

Shared functions, styles, windows and settings for a family of SillyTavern extensions, so they look the same, behave the same and don't get in each other's way. Install it once; every extension that uses it finds it when SillyTavern loads.

Extensions built on it:

- **[UniversalGenerator](https://github.com/FaraC-Creations/SillyTavern-UniversalGenerator)**: lorebook, character, persona and scenario generators.
- **[Toolbox](https://github.com/FaraC-Creations/SillyTavern-Toolbox)**: storytelling tools behind one button (CYOA, Snapshot, Mindview, Direct, Picture…).
- **[RPG Kit](https://github.com/FaraC-Creations/SillyTavern-RPGKit/tree/main)**: RPG sheets, dice, abilities, inventory, encounters and initiative.
- **[UI Additions](https://github.com/FaraC-Creations/SillyTavern-UIAdditions)**: a story home page, character pop-up editor, group and lorebook panels, a TTS player bar and more.

Install any of them, in any combination; each needs only the framework.

## Requirements

- SillyTavern 1.19 or newer.
- Optional: SillyTavern's **Image Generation** extension (for pictures), **TTS** extension (for read aloud) and **Connection Manager** (for connection profiles).

## Install

1. **Extensions → Install extension** → paste the repository URL. Or copy the `SillyTavern-Framework` folder into `data/<your-user>/extensions/` (just you) or `public/scripts/extensions/third-party/` (all users), keeping the folder name.
2. Install the extensions you want the same way.
3. Reload SillyTavern.

Keep the framework and the extensions updated together: each extension says plainly if it needs a newer framework.

## The Extension Framework drawer

In the left column of the Extensions panel. These are the **defaults for every extension**. Each extension's own drawer shows the same settings with **Use framework default** ticked; untick it to give that extension its own value.

- **Interface size** (per device), **Connection** (the current connection or a Chat Completion profile) and **Review before posting**.
- **Notifications:** one slider for how long every extension's notifications stay (info 3 s, success 2 s, warning 5 s, error 8 s, times 0–3). At 0 there are none, except errors, which always stay at least 8 s.
- **Stalled responses:** when the AI stops sending, a request is retried once, then stopped (or stopped at once, if you choose). With streaming: how long to wait for the first response (180 s) and for a response that goes quiet (60 s); without streaming, a time limit (300 s). 0 = never. Whatever arrived is kept.
- **Bars above the chat input** and **Buttons beside the wand:** their order, and which bars are hidden.
- **Reset window positions and sizes** (on this device).
- **Undo** the most recent create or save of any extension (also `/ext-undo`).

### Reasoning

For models that "think" before they answer. Thinking uses up the response length, so a thinking model can run out of room before it answers. These settings decide what extensions do about it.

- **Reasoning for extension requests:** **Off where possible** (the default; providers such as Z.ai, DeepSeek and Moonshot skip thinking, others get their lowest effort), **Low**, or **Same as chat**. Each extension can choose its own, and some features have their own choice.
- **Extra tokens for reasoning** (400): added to the response length when the model may still think.
- **Continue unfinished reasoning** (0 = never): when a model reasons but gives no answer, it's asked that many times to carry on from where it stopped. The new reasoning joins the same reasoning box.
- **Retry after failed reasoning** (on): if there's still no answer, the request is sent once more with reasoning off, with all the reasoning included.
- **Retry when little room is left after reasoning (%)** (15; greyed out while the retry is off): with streaming, when the reasoning ends with less than this share of the response length left for the answer, the answer is stopped before it shows and the retry runs at once. Requests that only need a short answer (RPG Kit's Pick for me) are exempt.
- **Also for chat messages** (off): applies the continues, the retry and the cutoff to SillyTavern's own chat replies too (Chat Completion). The continues add their thinking to the message's own reasoning block; while they run, SillyTavern's Stop button stays available and the "Thought for …" time keeps counting.

**Seeing the reasoning.** Wherever an extension shows a result in a window, the model's reasoning appears above it in a **Reasoning** box (only when there is some; it starts collapsed). Results posted to the chat keep their reasoning in SillyTavern's own reasoning block.

**Answer now.** While the AI is thinking, **Answer now** stops the reasoning and asks for the answer from it right away. It sits next to Stop in every extension window, in the wand menu's Extensions tab, on the input bar (through UI Additions), and as `/answer-now`. For SillyTavern's own chat replies it works while the reply is still thinking (streaming, Chat Completion).

## Shared behaviour you'll notice

- **Windows** move by their top bar and resize from the bottom-right corner; each kind remembers its place and size on this device. × closes them, like Escape.
- **Context sent to the AI** is the same panel everywhere: lorebooks as chips (click one to choose its entries), characters and personas, recent messages, a token estimate. Nothing is cut while it fits your Max context; when it doesn't, the least important parts go first, and you're told what was left out.
- **Stop:** each window's Stop stops only its own work. SillyTavern's Stop button stops only what is being written into the chat.
- **Pictures:** every picture window is the same workbench: a description, then an image prompt (editable; **New prompt** rewrites just the prompt), then **Draw picture** with SillyTavern's Image Generation.
- **Several devices:** extensions that keep shared data (drafts, sheets) keep it in their own files in your user folder, merged record by record, so one device doesn't overwrite another's work.

## For extension authors

Copy `loader.js` unchanged into your extension and load the framework with it:

```js
import { loadFramework } from './loader.js';

jQuery(async () => {
    let fw;
    try {
        fw = await loadFramework({ major: 2 });
    } catch (error) {
        toastr.error(error.message, 'My Extension'); // says what to install or update
        return;
    }
    fw.register('MyExtension', { displayName: 'My Extension' });
});
```

The full API is in [`docs/API.md`](docs/API.md), and the picture workbench's rules are in [`src/picture/DESIGN.md`](src/picture/DESIGN.md).
