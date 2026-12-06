/**
 * Pictures — the single-window image workbench.
 *
 * One block that holds the whole flow. Prompts are written in two stages: a rich prose
 * description of the picture (from the full context), then the image prompt converted
 * from it. The user sees the prompt; the description is in a collapsed section where it
 * can be read, edited and converted again.
 *
 *   [Generate] [Regenerate] [New prompt] [Answer now]  ← here, or in the host's own button bar (options.actions);
 *                                     New prompt: only the prompt again, from the description;
 *                                     Answer now: only while the AI is thinking
 *   ⟳ Describing the scene…           ← stage 1 status
 *   ▸ Reasoning                       ← only when the model reasoned; collapsed (one per stage)
 *   ▸ Description                     ← collapsed: the stage 1 text, editable, [Convert again]
 *   ⟳ Writing the image prompt…       ← stage 2 status, just above the prompt
 *   Image prompt
 *   ┌──────────────────────────────┐
 *   │ editable prompt              │
 *   └──────────────────────────────┘
 *   Added when drawing: <style line>  ← the art style, never part of the prompt
 *   drawing status
 *   [ picture ]                       ← appears once drawn
 *   [Draw picture / Draw again] [Post to chat]
 *   saved file: user/images/…  [Open image file] [Copy file location]
 *
 * See DESIGN.md for the design rules. The options are documented on createWorkbench below.
 */

import { reasoningBox, answerNowButton } from '../dom.js';
import { continueText, retryText } from '../send.js';
import { drawImage, cleanImagePrompt, filePath, imageGenerationAvailable, describeImage, convertDescription, applyStyle, styleLine } from './core.js';

/* Small DOM helpers, so the kit depends on nothing but SillyTavern. */
function el(tag, attrs = {}, ...children) {
    const node = document.createElement(tag);
    for (const [key, value] of Object.entries(attrs)) {
        if (value === null || value === undefined || value === false) continue;
        if (key.startsWith('on') && typeof value === 'function') node.addEventListener(key.slice(2), value);
        else if (key === 'class') node.className = value;
        else if (key === 'value') node.value = value;
        else if (key === 'hidden') node.hidden = !!value;
        else node.setAttribute(key, value === true ? '' : String(value));
    }
    for (const child of children.flat()) {
        if (child === null || child === undefined || child === false) continue;
        node.append(child instanceof Node ? child : String(child));
    }
    return node;
}
const fa = (name) => el('i', { class: `fa-solid ${name}`, 'aria-hidden': 'true' });

async function copyText(text) {
    try {
        await Promise.race([navigator.clipboard.writeText(text), new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), 1000))]);
        return true;
    } catch {
        return false;
    }
}

let counter = 0;

/** At most one update every `ms` (10 a second by default); flush() applies the latest now. */
function throttle(fn, ms = 100) {
    let last = 0;
    let timer = null;
    let pending;
    const run = () => { timer = null; last = Date.now(); fn(pending); };
    const call = (value) => {
        pending = value;
        if (!timer) timer = setTimeout(run, Math.max(0, ms - (Date.now() - last)));
    };
    call.flush = () => { if (timer) { clearTimeout(timer); run(); } };
    return call;
}

/**
 * Creates a workbench. Put `element` anywhere (a pop-up, a drawer, a panel).
 * @param {object} [o]
 * @param {(io: { onUpdate: (text: string) => void, onReasoning: Function, signal: AbortSignal }) => Promise<string>} [o.describe]
 *   Stage 1: writes the prose description (stream through onUpdate if you can). Use this when
 *   your extension writes the description itself; otherwise give describeOptions.
 * @param {() => object} [o.describeOptions] Options for the kit's own stage 1 (subject, context, framing, words).
 * @param {() => object} [o.convertOptions] Options for stage 2 (format, filter, framing, words).
 * @param {() => { format?: string, style?: string }} [o.styleOptions] The art style added to the prompt when drawing.
 * @param {(messages: object[], io: { onUpdate?: Function, onReasoning?: Function, signal?: AbortSignal, responseLength?: number }) => Promise<string>} [o.send]
 *   Sends a request for the kit's stages (default: SillyTavern's generateRaw, not streamed).
 * @param {boolean} [o.showGenerate=true] Show the kit's own Generate button. Set false when the host has
 *   its own Generate that calls `workbench.run(...)`.
 * @param {() => void} [o.onRegenerate] What Regenerate does (default: run both stages again).
 * @param {HTMLElement} [o.actions] Where Generate / Regenerate go (default: the workbench's own top bar).
 * @param {() => Record<string, string>} [o.drawArgs] Extra /imagine arguments for each drawing (width, height, steps, cfg, seed).
 * @param {(r: { prompt: string, drawnPrompt: string, description: string, url: string }) => Promise<void>} [o.onPost] Uses the picture
 *   (drawnPrompt: the prompt with the style line, as drawn). Omit for no Post button.
 * @param {string} [o.postLabel='Post to chat'] @param {string} [o.postIcon='fa-paper-plane']
 * @param {() => boolean} [o.canPost] Whether Post is offered right now.
 * @param {() => string} [o.drawnMessage] Status text after drawing.
 * @param {{ prompt?: string, description?: string, url?: string|null }} [o.initial] Restored state.
 * @param {(s: { prompt: string, description: string, url: string|null }) => void} [o.onChange] Called when anything changes (to keep it).
 * @param {(prompt: string) => void} [o.onUnavailable] Called instead of drawing when Image Generation is off.
 * @param {object} [o.labels] prompt, placeholder, generate, regenerate, draw, drawAgain, description, convert.
 * @param {{ button?: string, primary?: string, box?: string, description?: string, root?: string }} [o.classes] Extra classes, to match the host's look
 *   (box: the prompt box; description: the description box).
 * @param {string} [o.idPrefix] Prefix for element ids.
 * @param {string} [o.ext] The extension using it: its reasoning and connection settings apply to the
 *   kit's own requests (when no `send` is given).
 */
export function createWorkbench(o = {}) {
    const n = ++counter;
    const idPrefix = o.idPrefix || `ik-wb-${n}`;
    const canWrite = typeof o.describe === 'function' || typeof o.describeOptions === 'function';
    const labels = {
        prompt: 'Image prompt',
        placeholder: canWrite || o.showGenerate === false
            ? 'Press Generate to have the AI write the image prompt, or write or paste your own here.'
            : 'Write or paste an image prompt here.',
        generate: 'Generate',
        regenerate: 'Regenerate',
        newPrompt: 'New prompt',
        draw: 'Draw picture',
        drawAgain: 'Draw again',
        description: 'Description',
        convert: 'Convert again',
        ...(o.labels || {}),
    };
    const cls = { button: '', primary: '', box: '', description: '', root: '', ...(o.classes || {}) };
    const btnClass = (primary) => ['menu_button', 'ik-btn', cls.button, primary ? `ik-btn--primary ${cls.primary}` : ''].filter(Boolean).join(' ');

    const state = { prompt: o.initial?.prompt ?? '', description: o.initial?.description ?? '', url: o.initial?.url ?? null };
    let writing = null; // AbortController while a stage runs
    let stage = null; // 'describe' | 'convert'
    let drawing = false;
    let posting = false;
    let visible = true;

    const changed = () => o.onChange?.({ prompt: state.prompt, description: state.description, url: state.url });

    /* ---- elements */
    const boxId = `${idPrefix}-prompt`;
    const box = el('textarea', {
        id: boxId,
        class: `text_pole ik-prompt ${cls.box}`.trim(),
        rows: 6,
        value: state.prompt,
        placeholder: labels.placeholder,
        spellcheck: 'true',
        oninput: () => { state.prompt = box.value; changed(); update(); },
    });
    const descId = `${idPrefix}-description`;
    const descBox = el('textarea', {
        id: descId,
        class: `text_pole ik-description-text ${cls.description}`.trim(),
        rows: 8,
        value: state.description,
        placeholder: 'The description the image prompt is written from appears here. You can edit it and convert it again.',
        oninput: () => { state.description = descBox.value; changed(); update(); },
    });
    // Each step's progress shows just above what it writes.
    const statusEl = (stage) => el('div', { class: `ik-status ik-status--${stage}`, role: 'status', 'aria-live': 'polite' });
    const statuses = { describe: statusEl('describe'), convert: statusEl('convert'), draw: statusEl('draw') };
    // The model's reasoning for each writing stage: hidden until there is some, collapsed.
    const reasoning = { describe: reasoningBox({ label: 'Reasoning (description)' }), convert: reasoningBox({ label: 'Reasoning (prompt)' }) };
    const styleNote = el('div', { class: 'ik-style-note ik-hint', hidden: true });
    const preview = el('img', { class: 'ik-preview', alt: 'Generated picture', hidden: true });
    const pathEl = el('code', { class: 'ik-path' });

    const generateBtn = canWrite && o.showGenerate !== false
        ? el('button', { type: 'button', class: `${btnClass(true)} ik-generate`, onclick: () => (writing ? stop() : run()) },
            fa('fa-wand-magic-sparkles'), el('span', {}, labels.generate))
        : null;
    const regenerateBtn = canWrite || o.onRegenerate
        ? el('button', {
            type: 'button', class: `${btnClass(false)} ik-regenerate`, title: 'Write a new description and a new image prompt',
            onclick: () => { if (busy()) return; if (o.onRegenerate) o.onRegenerate(); else run(); },
        }, fa('fa-rotate'), el('span', {}, labels.regenerate))
        : null;
    // Only the image prompt again, from the current description (which is kept).
    const newPromptBtn = el('button', {
        type: 'button', class: `${btnClass(false)} ik-new-prompt`, hidden: true,
        title: 'Write the image prompt again from the current description (the description is kept)',
        onclick: () => convertAgain(),
    }, fa('fa-arrows-rotate'), el('span', {}, labels.newPrompt));
    // Answer now: shown only while the AI is thinking in a stage.
    const answerBtn = answerNowButton({ className: `ik-btn ${cls.button ?? ''}` });
    const convertBtn = el('button', {
        type: 'button', class: `${btnClass(false)} ik-convert`, title: 'Write the image prompt again from this description',
        onclick: () => convertAgain(),
    }, fa('fa-arrows-rotate'), el('span', {}, labels.convert));
    const description = el('details', { class: 'ik-description' },
        el('summary', {}, labels.description, el('span', { class: 'ik-hint' }, ' — what the image prompt was written from')),
        el('label', { for: descId, class: 'ik-sr-only' }, labels.description),
        descBox,
        el('div', { class: 'ik-bar' }, convertBtn));
    const drawBtn = el('button', { type: 'button', class: `${btnClass(true)} ik-draw`, onclick: () => draw() },
        fa('fa-image'), el('span', {}, labels.draw));
    const postBtn = o.onPost
        ? el('button', { type: 'button', class: `${btnClass(true)} ik-post`, hidden: true, onclick: () => post() },
            fa(o.postIcon || 'fa-paper-plane'), el('span', {}, o.postLabel || 'Post to chat'))
        : null;

    const copyBtn = el('button', {
        type: 'button', class: btnClass(false), title: 'Copy where the picture is saved',
        onclick: async () => {
            if (!state.url) return;
            if (await copyText(filePath(state.url))) { setStatus('File location copied.', 'ok'); return; }
            const range = document.createRange();
            range.selectNodeContents(pathEl);
            const selection = window.getSelection();
            selection.removeAllRanges();
            selection.addRange(range);
            setStatus('Your browser blocked copying. The file location is selected: press Ctrl+C (or ⌘+C) to copy it.', 'warn');
        },
    }, fa('fa-copy'), 'Copy file location');
    const fileRow = el('div', { class: 'ik-file', hidden: true },
        el('div', { class: 'ik-hint' }, 'Saved in your SillyTavern user data folder (usually data/default-user) as:'),
        pathEl,
        el('div', { class: 'ik-bar' },
            el('button', {
                type: 'button', class: btnClass(false), title: 'Open the picture file in a new browser tab',
                onclick: () => { if (state.url) window.open(state.url, '_blank', 'noopener'); },
            }, fa('fa-up-right-from-square'), 'Open image file'),
            copyBtn));

    const ownActions = !o.actions ? el('div', { class: 'ik-bar ik-actions' }) : null;
    const actionHost = o.actions || ownActions;
    [generateBtn, regenerateBtn, newPromptBtn, answerBtn.el].filter(Boolean).forEach((b) => actionHost.append(b));

    const element = el('div', { class: `ik-workbench ${cls.root}`.trim() },
        ownActions,
        statuses.describe,
        reasoning.describe.el,
        description,
        statuses.convert,
        reasoning.convert.el,
        el('label', { for: boxId, class: 'ik-label' }, labels.prompt),
        box,
        styleNote,
        statuses.draw,
        preview,
        el('div', { class: 'ik-bar ik-draw-bar' }, drawBtn, postBtn),
        fileRow,
    );

    /* ---- behaviour */
    const busy = () => !!writing || drawing || posting;

    /** Shows a message in one step's status line (and clears the others). */
    function showStatus(stage, text, type = 'info') {
        for (const [name, node] of Object.entries(statuses)) {
            const on = name === stage && !!text;
            node.dataset.type = on ? type : '';
            node.replaceChildren(...(on ? [type === 'busy' ? fa('fa-spinner fa-spin') : null, text].filter(Boolean) : []));
        }
    }
    /** The host's messages go to the status line above the picture. */
    const setStatus = (text, type = 'info') => showStatus('draw', text, type);

    /** The style line, as it will be added when drawing. */
    function currentStyle() {
        const { format = 'natural', style = 'none' } = o.styleOptions?.() ?? {};
        return { format, style, line: styleLine(format, style) };
    }

    function showPicture() {
        preview.hidden = !state.url;
        if (state.url) preview.src = state.url;
        pathEl.textContent = state.url ? filePath(state.url) : '';
        fileRow.hidden = !state.url;
    }

    function update() {
        const empty = !box.value.trim();
        const isBusy = busy();
        element.hidden = !visible;
        if (regenerateBtn) {
            regenerateBtn.hidden = !visible;
            regenerateBtn.disabled = isBusy || empty;
        }
        newPromptBtn.hidden = !visible || !descBox.value.trim();
        newPromptBtn.disabled = isBusy;
        if (generateBtn) {
            generateBtn.hidden = !visible;
            generateBtn.disabled = drawing || posting;
            generateBtn.lastChild.textContent = writing ? 'Stop' : labels.generate;
        }
        box.readOnly = stage === 'convert';
        descBox.readOnly = stage === 'describe';
        convertBtn.disabled = isBusy || !descBox.value.trim();
        const { line } = currentStyle();
        styleNote.hidden = !line;
        styleNote.textContent = line ? `Added when drawing: ${line}` : '';
        drawBtn.disabled = isBusy || empty;
        drawBtn.lastChild.textContent = state.url ? labels.drawAgain : labels.draw;
        if (postBtn) {
            postBtn.hidden = !state.url || (o.canPost ? !o.canPost() : false);
            postBtn.disabled = isBusy;
        }
    }

    /** Runs one stage, streaming into `target`. Keeps the old text on failure, the partial text when stopped. */
    async function runStage(name, target, fn, busyText) {
        const before = target.value;
        stage = name;
        target.value = '';
        update();
        showStatus(name, busyText, 'busy');
        // Streamed text is shown at most 10 times a second (each redraw re-blurs blurred themes).
        const show = throttle((t) => { target.value = String(t ?? ''); });
        // While the model reasons: "Thinking… (N words of reasoning)", and the reasoning in its box.
        reasoning[name]?.clear();
        const onReasoning = answerBtn.listen(reasoning[name] ? reasoning[name].listen((a) => status(a)) : (a) => status(a));
        const status = (a) => {
            if (a?.phase === 'thinking') showStatus(name, `${busyText.replace(/…$/, '')}: thinking… (${a.words} ${a.words === 1 ? 'word' : 'words'} of reasoning)`, 'busy');
            else if (a?.phase === 'waiting') showStatus(name, `${busyText.replace(/…$/, '')}: no response for ${a.seconds} s…`, 'busy');
            else if (a?.phase === 'continue') showStatus(name, continueText(a), 'busy');
            else if (a?.phase === 'retry') showStatus(name, retryText(a), 'busy');
            else showStatus(name, busyText, 'busy');
        };
        try {
            const text = await fn({ onUpdate: show, onReasoning, signal: writing.signal }).finally(() => show.flush());
            const clean = name === 'convert' ? cleanImagePrompt(text) : String(text ?? '').trim();
            if (!clean) throw new Error(name === 'convert' ? 'The AI returned an empty prompt. Try again.' : 'The AI returned an empty description. Try again.');
            target.value = clean;
            return clean;
        } catch (err) {
            err.stage = name;
            const stopped = err?.name === 'AbortError' || writing?.signal.aborted;
            const partial = String(err?.partial ?? (stopped ? target.value : '')).trim();
            target.value = (name === 'convert' ? cleanImagePrompt(partial) : partial) || before;
            err.stoppedHere = stopped;
            throw err;
        } finally {
            answerBtn.hide();
            if (name === 'convert') state.prompt = box.value;
            else state.description = descBox.value;
            stage = null;
            changed();
        }
    }

    const convertWith = (description) => ({ onUpdate, onReasoning, signal }) => convertDescription({
        ...(o.convertOptions?.() ?? {}),
        description,
        ext: o.ext,
        send: o.send,
        onUpdate,
        onReasoning,
        signal,
    });

    /**
     * Writes the description (stage 1), then the image prompt from it (stage 2).
     * @param {Function} [describeFn] Stage 1 writer for this run (default: options.describe, or the kit's own).
     * @returns {Promise<{ description: string, prompt: string }|null>} Null if stopped.
     */
    const stageOf = (err) => (err?.stage === 'describe' ? 'describe' : 'convert');

    async function run(describeFn) {
        if (busy()) return null;
        const describe = describeFn ?? o.describe ?? (({ onUpdate, onReasoning, signal }) => describeImage({ ...(o.describeOptions?.() ?? {}), ext: o.ext, send: o.send, onUpdate, onReasoning, signal }));
        writing = new AbortController();
        update();
        try {
            const description = await runStage('describe', descBox, describe, 'Describing the scene…');
            const prompt = await runStage('convert', box, convertWith(description), 'Writing the image prompt…');
            showStatus('convert', 'Prompt written. Edit it if you like, then draw the picture.', 'ok');
            return { description, prompt };
        } catch (err) {
            const where = stageOf(err);
            if (err?.stoppedHere) {
                showStatus(where, 'Stopped.', 'info');
                return null;
            }
            showStatus(where, `Could not write the ${where === 'describe' ? 'description' : 'prompt'}: ${err?.message || err}`, 'error');
            throw err;
        } finally {
            writing = null;
            update();
        }
    }

    /** Stage 2 only, from the (possibly edited) description. */
    async function convertAgain() {
        const description = descBox.value.trim();
        if (!description || busy()) return null;
        writing = new AbortController();
        update();
        try {
            const prompt = await runStage('convert', box, convertWith(description), 'Writing the image prompt…');
            showStatus('convert', 'Prompt written from the description.', 'ok');
            return prompt;
        } catch (err) {
            if (err?.stoppedHere) showStatus('convert', 'Stopped.', 'info');
            else showStatus('convert', `Could not write the prompt: ${err?.message || err}`, 'error');
            return null;
        } finally {
            writing = null;
            update();
        }
    }

    function stop() {
        writing?.abort();
    }

    async function draw() {
        const prompt = box.value.trim();
        if (!prompt || busy()) return;
        if (!imageGenerationAvailable()) {
            if (o.onUnavailable) o.onUnavailable(prompt);
            else setStatus('SillyTavern\'s Image Generation extension isn\'t enabled. Set it up under Extensions → Image Generation, then draw again.', 'warn');
            return;
        }
        drawing = true;
        update();
        setStatus('Drawing the picture… (this can take a while, depending on your Image Generation source)', 'busy');
        try {
            const { format, style } = currentStyle();
            state.drawnPrompt = applyStyle(prompt, format, style);
            state.url = await drawImage(state.drawnPrompt, o.drawArgs?.() ?? {});
            changed();
            showPicture();
            update();
            const label = (o.postLabel || 'Post to chat').toLowerCase();
            setStatus(o.drawnMessage?.() ?? (postBtn && !postBtn.hidden ? `Done. ${label[0].toUpperCase()}${label.slice(1)}, or edit the prompt and draw again.` : 'Done. Edit the prompt and draw again if you like.'), 'ok');
        } catch (err) {
            console.error('[Extension Framework] Image generation failed', err);
            setStatus(`Image generation failed: ${err?.message || err}`, 'error');
        } finally {
            drawing = false;
            update();
        }
    }

    async function post() {
        if (!state.url || !o.onPost || busy()) return;
        posting = true;
        update();
        try {
            await o.onPost({ prompt: box.value.trim(), drawnPrompt: state.drawnPrompt || box.value.trim(), description: descBox.value.trim(), url: state.url });
        } catch (err) {
            setStatus(`Could not post: ${err?.message || err}`, 'error');
        } finally {
            posting = false;
            update();
        }
    }

    showPicture();
    update();

    return {
        element,
        run,
        convertAgain,
        stop,
        draw,
        setStatus,
        /** Re-checks button states (e.g. after the host's settings change). */
        refresh: update,
        /** Shows or hides the workbench and its Generate / Regenerate buttons. */
        setVisible(on) { visible = !!on; update(); },
        getPrompt: () => box.value,
        setPrompt(text) { box.value = String(text ?? ''); state.prompt = box.value; changed(); update(); },
        getDescription: () => descBox.value,
        setDescription(text) { descBox.value = String(text ?? ''); state.description = descBox.value; changed(); update(); },
        getUrl: () => state.url,
        /** Empties everything. */
        clear() { box.value = ''; descBox.value = ''; Object.assign(state, { prompt: '', description: '', url: null, drawnPrompt: '' }); changed(); showPicture(); update(); setStatus(''); },
        isBusy: busy,
    };
}
