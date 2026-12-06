# Image workbench: design guide

This guide is for anyone, human or AI assistant, building a picture-making interface in a SillyTavern extension. Follow it to get the same single-window flow as every picture window in this family of extensions, whether you use the framework's workbench or build one by hand.

**If you can, use the framework's workbench**: the Extension Framework's picture module (`framework.picture`, `createWorkbench`). Build by hand only when you need a different layout, and then keep the behaviour below.

---

## 1. Principle

Everything happens in **one window**. The user writes or generates a prompt, edits it, draws, draws again, and uses the picture without a second pop-up opening. Each step stays visible, so they can go back to any of them.

The prompt is **the user's text**. The AI only proposes it. The user can type or paste their own, and drawing it never calls the language model.

## 2. Layout

From top to bottom, in one column:

```
[Generate] [Regenerate]            ← action row (or the host's own Generate row)
⟳ description status                ← "Describing the scene…"; hidden when empty
▸ Description — what the image prompt was written from   ← collapsed <details>
    (editable prose description, [Convert again])
⟳ prompt status                     ← "Writing the image prompt…", "Prompt written…"
Image prompt                        ← label, bold
┌──────────────────────────────┐
│ editable prompt (monospace)  │   ← textarea, ≥ 8em tall, vertical resize
└──────────────────────────────┘
Added when drawing: Watercolour painting with soft washes…   ← the style line, small, muted; hidden for "None"
⟳ draw status                       ← "Drawing the picture…", "Done…"
┌──────────────┐
│   picture    │                     ← centred, max 100% wide, max 60vh tall; hidden until drawn
└──────────────┘
[Draw picture | Draw again] [Post to chat]
Saved in your SillyTavern user data folder (usually data/default-user) as:
user/images/…/123.png               ← monospace, wraps anywhere
[Open image file] [Copy file location]
```

Rules:

- **Picture placement:** the picture always sits *between* the prompt and the Draw button. The newest result appears right above the control that makes another.
- **Post placement:** Post goes *beside* Draw again, never above the picture.
- **Regenerate placement:** Regenerate sits *beside* Generate, in the same row.
- **Description placement:** the description comes *above* the prompt, because it is written first. It is collapsed by default and doesn't open by itself while it is being written. The user sees one result, the prompt. The description is there to read, edit and **Convert again** (stage 2 only) when one detail is wrong.
- **Status placement:** each stage has its own status line just above its box: the description's above the description, the prompt's above the prompt label, and drawing's above the picture. Only one shows at a time.
- **Style line:** the art style is not written by the AI. It is a fixed line added to the end of the prompt when drawing, shown read-only under the prompt box as "Added when drawing: …". Changing the style changes this line straight away; the next Draw uses it, with no new prompt.
- **Options:** settings that change the prompt (subject, framing, format, art style, filter, word target, context) go *above* the action row. Image settings (aspect ratio, steps, CFG, seed) go in a collapsed section labelled "Image settings", with empty fields meaning "use Image Generation's setting".
- **File row:** the saved-file row appears only once there is a picture.

## 3. States

| State | Prompt box | Generate | Regenerate | Draw | Post |
| --- | --- | --- | --- | --- | --- |
| Empty | editable, placeholder | enabled | **disabled** | **disabled** ("Draw picture") | hidden |
| Prompt, no picture | editable | enabled | enabled | enabled ("Draw picture") | hidden |
| Describing (stage 1) | editable; the description streams in | becomes **Stop** | disabled | disabled | disabled |
| Converting (stage 2) | read-only, the prompt streams in | becomes **Stop** | disabled | disabled | disabled |
| Drawing | editable | disabled | disabled | disabled | disabled |
| Picture shown | editable | enabled | enabled | enabled ("**Draw again**") | shown, enabled |
| Posting | editable | disabled | disabled | disabled | disabled |

- **Draw availability:** Draw is disabled whenever the box is empty or only whitespace. Re-check on every input event.
- **Box contents:** Generate and Regenerate *replace* the description and then the prompt. If a stage fails, put its previous text back. If the user stops it, keep what was written so far. A stopped description is not converted.
- **Convert again:** enabled when there is a description and nothing is running. It writes only the prompt.
- **Prompt changes:** editing the prompt never removes the current picture. The next Draw replaces it.
- **Keeping work:** keep the prompt and picture if the window closes without posting, for example until the chat changes. After posting, start empty.

## 4. Status lines

One sentence, in plain words, with a `data-type` of `busy`, `ok`, `info`, `warn` or `error`, in the status line of the stage it is about:

- **busy** (with a spinner icon):
  - "Describing the scene…", then "Writing the image prompt…"
  - while the model reasons, say so: "Describing the scene: thinking… (120 words of reasoning)", and back to "Describing the scene…" once the answer starts
  - if the host asks again after reasoning with no answer: "No answer after reasoning; asking again without it…"
  - "Drawing the picture… (this can take a while, depending on your Image Generation source)"
- **ok**:
  - "Prompt written. Edit it if you like, then draw the picture."
  - "Done. Post it, or edit the prompt and draw again."
- **warn**: when Image Generation isn't enabled, say so and say where to set it up (Extensions → Image Generation). Keep the prompt so it can be copied.
- **error**: "Image generation failed: \<reason>", "Could not write the description: \<reason>" or "Could not write the prompt: \<reason>". Never just "Error".

## 5. Look

Use SillyTavern's own classes and theme variables, so the window follows the user's theme:

- **Buttons:** `menu_button`, with:
  - `display: inline-flex`, icon then label, `gap: 0.45em`;
  - **minimum 44 × 44 px** (touch);
  - `padding: 0.35em 0.8em`.
- **Main action of each step** (Generate, Draw, Post):
  - border `var(--SmartThemeQuoteColor)`;
  - background `color-mix(in srgb, var(--SmartThemeQuoteColor) 30%, transparent)`;
  - `font-weight: 600`.
- **Secondary buttons** (Regenerate, Open, Copy): plain `menu_button`.
- **Disabled buttons:** `opacity: .4; filter: grayscale(.6); cursor: not-allowed`.
- **Text fields:** `text_pole`. Prompt box in `var(--monoFontFamily)`, `0.9em`.
- **Colours:**
  - text `var(--SmartThemeBodyColor)`;
  - borders `var(--SmartThemeBorderColor)`;
  - surfaces `var(--SmartThemeBlurTintColor)`;
  - errors `var(--fullred)`;
  - warnings `var(--warning)`.
- **Sizing:** everything in `em`, so one `font-size` on the root scales the whole window. Spacing is `0.5em` between blocks.
- **Picture:** `border: 1px solid var(--SmartThemeBorderColor); border-radius: .5em`.
- **Icons:** Font Awesome, which SillyTavern loads:
  - Generate `fa-wand-magic-sparkles`;
  - Regenerate `fa-rotate`;
  - Draw `fa-image`;
  - Post `fa-paper-plane`;
  - Open `fa-up-right-from-square`;
  - Copy `fa-copy`;
  - busy `fa-spinner fa-spin`.
- **Narrow screens** (≤ 600 px): the Draw/Post row's buttons stretch to share the width.
- **Redraws:** nothing in the window should change more than 10 times a second. Throttle streamed text to one update per 100 ms, and flush the latest before showing the final text. Spin the busy icon in steps (`animation-timing-function: steps(8)`) and avoid smooth animations, because every redraw re-blurs the background in themes that use blur.
- **Hidden elements:** never let your own `display:` rules override the `hidden` attribute. Add `[hidden] { display: none !important }` inside your root.

## 6. Accessibility

- **Labels:** every field has a `<label for>`.
- **Status line:** `role="status" aria-live="polite"`.
- **Focus:** a visible `:focus-visible` outline (2 px, accent colour).
- **Picture:** has `alt`.
- **Buttons:** real `<button type="button">` elements, never clickable `div`s.

## 7. Writing the prompt: two stages

A model asked to write an image prompt straight from a lot of prose context tends to do it badly, so the prompt is written in two requests. Neither request sends the whole roleplay prompt.

**Stage 1: describe.** It gets the full context the user chose, and is asked for a rich, concrete prose description of one picture "as if describing a finished illustration to someone who will paint it". For each person or creature, the description covers:
- full appearance: apparent age, gender, build, height; hair colour, length and style; eye colour; skin tone; distinctive features; clothing and accessories with colours and materials;
- expression, pose and what the hands are doing;
- where each one is relative to the others.

Then it covers the setting, important objects, lighting, colours and mood. Details come from the context and must not contradict it; gaps are filled plausibly. It describes one moment: no story, no sounds or smells. The framing is given. There are no format or style rules at this stage.

**Stage 2: convert.** It gets *only* the description, never the chat or lore, and turns it into the prompt:
1. **Visible only:** keep only what the camera sees in this framing. Drop anything out of frame or hidden, and drop thoughts, backstory, sounds and smells.
2. **Bodies and positions:** make them unambiguous: how many people, who is where (left, right, foreground, background), which way each faces, the pose, each hand.
3. **Simplify:** reduce layered clothing to its main pieces and colours, settle contradictions, and drop details too small for the framing.
4. **No names:** describe people by their looks and keep several people distinguishable. Keep the key appearance details.
5. **Format:**
   - *Natural:* flowing paragraphs in the order subject + pose/action → appearance/clothing/details → props/materials → composition/framing/perspective → environment/background → lighting/color/mood, with a new paragraph for each new subject.
   - *Tags:* comma-separated tags in the same order.
6. **Filter** (optional): instructions for a look, such as Anime (vivid colour words, large expressive eyes, exaggerated expressions) or Black and white (no colour words; include "black and white" and "monochrome").
7. **No medium or style:** don't name an art medium or visual style (photograph, painting, anime, 3D render…). The style is added separately.
8. **Safety:** no real people or artists, no text, no watermarks.

**Art style.** Add the chosen style as a fixed line at the end of the prompt *when drawing*: after a comma for tags, as a new paragraph for natural sentences. Keep it out of the prompt box, so the user can draw the same prompt in several styles. Store the prompt as drawn (with the style line) with the picture.

Treat reasoning the same way in both stages (follow the user's reasoning setting), so the user controls it in one place.

**Length.** A user's word target goes to the description in full (85–115 %). The prompt gets `PROMPT_RATIO` (1.25) times it, rounded to 5. Without a target, the description is 150–250 words and the prompt 190–315.

Clean the prompt: strip code fences, a leading "Prompt:", quotes and reasoning blocks. `core.js` has all of this (`describeImage`, `convertDescription`, `writeImagePrompt`, `cleanImagePrompt`).

**Streaming:** stream both stages into their boxes, so the wait feels short, and offer Stop.

## 8. Drawing

Draw through SillyTavern's Image Generation slash command, without posting:

```js
const url = await SillyTavern.getContext().SlashCommandParser.commands.imagine.callback({ quiet: 'true', ...args }, prompt);
```

- **Return value:** the image URL (saved under `user/images/…`).
- **Per-picture settings:** `args` may hold `width`, `height`, `steps`, `cfg` and `seed` for this one picture. Image Generation puts its own settings back afterwards. Check the command's `namedArgumentList` for these names first, because some SillyTavern versions don't accept them.
- **Aspect ratio:** keep the pixel count of the user's size (`extension_settings.sd.width × height`) and round to multiples of 64. That suits SD 1.5 as well as SDXL or Flux.
- **Draw again:** pass `seed: '-1'` for a new random seed.
- **Image Generation off:** check before drawing, and explain where to enable it.

## 9. Posting a picture to the chat

Use SillyTavern's media format, as Image Generation does:

```js
message.extra.media = [{ url, type: 'image', title: prompt, source: 'generated' }];
message.extra.media_display = 'gallery';
message.extra.media_index = 0;
message.extra.inline_image = false;
```

The message text is usually a short caption, such as "*Picture of the harbour*". Push the message, render it with `addOneMessage`, then `saveChat()`.

After posting, close the window and confirm with a short toast. Other uses, such as setting an avatar or attaching to a lorebook entry, follow the same pattern: one clear primary button beside Draw again, named for what it does.

## 10. Checklist

- [ ] One window; no second pop-up for review.
- [ ] Prompt written in two stages (describe with context, convert without it); description collapsed, editable, with Convert again.
- [ ] Prompt box editable, accepts pasted prompts, drawing them needs no AI.
- [ ] Regenerate beside Generate; disabled while the box is empty.
- [ ] Draw disabled while empty; "Draw again" once a picture exists.
- [ ] Description above the prompt; each stage's status line just above its box.
- [ ] Art style added when drawing (shown under the prompt), never written by the AI; filters shape stage 2.
- [ ] Picture between the box and the Draw row; Post beside Draw again.
- [ ] Status lines with plain sentences; spinner while busy; "thinking…" while the model reasons.
- [ ] Stop while writing keeps what was written; failures restore the previous prompt.
- [ ] Saved-file path with Open and Copy (with a fallback that selects the text if the clipboard is blocked).
- [ ] Theme variables only; em sizing; 44 px touch targets; `[hidden]` respected.
- [ ] Prompt and picture kept if the window closes without posting.
