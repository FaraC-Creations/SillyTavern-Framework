/**
 * The generate → review → confirm dialog (decisions D27, D28, D34).
 *
 * Request inputs at the top; Generate streams the answer into an editable box with a status line
 * above it (no toasts while the user is watching, except errors). Then Confirm, Regenerate,
 * Revise (with guidance), Preview prompt, Edit prompt, Discard. A stopped answer keeps its text.
 */
import { el, button, field, section, liveRegion, reasoningBox, answerNowButton } from './dom.js';
import { debounce, countWords, formatNumber } from './util.js';
import { makeRoot, showPopup, confirm, promptPreview, dialogHeader } from './dialogs.js';
import { ctx } from '../st.js';
import { send, reasoningStatus } from './send.js';
import { countTokens } from './tokens.js';
import { toast } from './toast.js';
import { explainError } from './errors.js';
import { composeMessages, plainPrompt, fillTemplate, promptEditor } from './templates.js';
import { createPlayer, readAloudButton } from './tts.js';

export const DEFAULT_GUIDANCE = Object.freeze({
    regenerate: 'Additional guidance from the user for this attempt (follow it closely): {{guidance}}',
    revise: 'Revise your previous response according to the guidance below. Keep everything that the guidance doesn\'t ask you to change, keep the same output format, and keep the length target.\nGuidance: {{guidance}}',
});

function defaultFormat(result, fields) {
    const parts = [];
    if (fields.title) parts.push(`<title>${result.title ?? ''}</title>`);
    if (fields.keywords) parts.push(`<keywords>${(result.keywords ?? []).join(', ')}</keywords>`);
    if (fields.tagged === false) return result.content ?? '';
    parts.push(`<content>\n${result.content ?? ''}\n</content>`);
    return parts.join('\n');
}

/**
 * @param {string} ext
 * @param {object} p
 * @param {string} p.title
 * @param {(container: HTMLElement, state: object) => void} p.renderInputs Builds the request inputs.
 * @param {object} p.state Input state (changed by renderInputs).
 * @param {(state: object) => Promise<{ key?: string, template: {system,user}, parts: object, maxTokens: number, note?: string }>} p.build
 * @param {(text: string) => { title?: string, keywords?: string[], content: string }} p.parse
 * @param {{ title?: boolean, keywords?: boolean, tagged?: boolean }} [p.fields]
 * @param {boolean} [p.autoStart]
 * @param {string} [p.confirmLabel]
 * @param {{ get, set, clear }|null} [p.promptStore] Edited prompts.
 * @param {(state) => string} [p.promptKey]
 * @param {Record<string,string>} [p.promptHelp] What each placeholder stands for.
 * @param {string} [p.promptNote] Where an edited prompt is used.
 * @param {{ regenerate: string, revise: string }} [p.guidance] Templates with {{guidance}}.
 * @param {() => string|null} [p.voice] Read-aloud voice.
 * @param {object|null} [p.initialResult] Start from existing text (Regenerate/Revise right away).
 * @param {object|null} [p.initialPrompt]
 * @returns {Promise<null | { state, result, prompt }>}
 */
export async function generationDialog(ext, { title, renderInputs, state, build, parse, fields = {}, autoStart = false, confirmLabel = 'Confirm', promptStore = null, promptKey = null, promptHelp = {}, promptNote = '', guidance = DEFAULT_GUIDANCE, voice = () => null, initialResult = null, initialPrompt = null }) {
    const { Popup, POPUP_TYPE, POPUP_RESULT } = ctx();
    const root = makeRoot(ext, 'stf-gen');
    const announcer = liveRegion();
    let phase = 'input'; // input | generating | review
    let controller = null;
    let result = null;
    let confirmed = false;
    let popup;

    const inputsBox = el('div', { class: 'stf-gen-inputs' });
    renderInputs(inputsBox, state);
    const customBadge = el('span', { class: 'stf-badge stf-badge--on stf-custom-badge', text: 'Custom prompt', hidden: true, title: 'An edited prompt is saved for this request. Use Edit prompt to change or reset it.' });
    const refreshBadge = () => {
        if (!promptStore || !promptKey) return;
        customBadge.hidden = !promptStore.get(promptKey(state));
    };
    for (const type of ['change', 'input']) inputsBox.addEventListener(type, () => setTimeout(refreshBadge, 0));
    refreshBadge();
    const inputsSection = section('Request', inputsBox, { open: true, className: 'stf-gen-request' });

    const statusLine = el('div', { class: 'stf-status', attrs: { role: 'status', 'aria-live': 'polite' } });

    const titleInput = el('input', { type: 'text', class: 'text_pole' });
    const keywordsInput = el('input', { type: 'text', class: 'text_pole', placeholder: 'comma, separated, keywords' });
    const contentInput = el('textarea', { class: 'text_pole stf-output', rows: 14 });
    const stats = el('div', { class: 'stf-hint stf-stats', attrs: { 'aria-live': 'off' } });
    const updateStats = debounce(async () => {
        const words = countWords(contentInput.value);
        const tokens = await countTokens(contentInput.value);
        stats.textContent = `${formatNumber(words)} words · ${formatNumber(tokens)} tokens`;
    }, 300);
    contentInput.addEventListener('input', updateStats);

    const outputBox = el('div', { class: 'stf-gen-output' }, [
        fields.title ? field('Title', titleInput).wrap : null,
        fields.keywords ? field('Keywords', keywordsInput, { hint: 'Used only when this entry is not constant.' }).wrap : null,
        field('Generated text', contentInput, { hint: 'You can edit the text before confirming.' }).wrap,
        el('div', { class: 'stf-output-tools' }, [readAloudButton(() => contentInput.value, { ext, voice, source: 'generator' }), stats]),
    ]);
    outputBox.hidden = true;

    const guidanceInput = el('textarea', { class: 'text_pole', rows: 2, placeholder: 'e.g. make it darker, give the leader a name, focus on trade' });
    const guidanceBox = field('Additional guidance', guidanceInput).wrap;
    guidanceBox.hidden = true;

    const bar = el('div', { class: 'stf-button-bar' });
    const reasoning = reasoningBox();
    const answerBtn = answerNowButton();
    root.append(dialogHeader(title, customBadge), inputsSection.details, statusLine, reasoning.el, outputBox, guidanceBox, createPlayer(), bar, announcer);

    const currentResult = () => ({
        title: titleInput.value.trim(),
        keywords: keywordsInput.value.split(',').map((x) => x.trim()).filter(Boolean),
        content: contentInput.value.trim(),
    });

    const showResult = (r) => {
        titleInput.value = r.title ?? '';
        keywordsInput.value = (r.keywords ?? []).join(', ');
        contentInput.value = r.content ?? '';
        updateStats();
    };

    let usedPrompt = initialPrompt ?? null;
    async function buildMessages(mode) {
        const built = await build(state);
        const template = (promptStore && built.key && promptStore.get(built.key)) || built.template;
        const messages = composeMessages(template, built.parts);
        const plain = plainPrompt(built, promptStore);
        const g = guidanceInput.value.trim();
        if (mode === 'guided' && g) {
            const last = messages[messages.length - 1];
            const line = fillTemplate(guidance.regenerate, { guidance: g });
            last.content += '\n\n' + line;
            plain.user += '\n\n' + line;
        }
        built.plain = plain;
        if (mode === 'revise' && g) {
            messages.push({ role: 'assistant', content: defaultFormat(currentResult(), fields) });
            messages.push({ role: 'user', content: fillTemplate(guidance.revise, { guidance: g }) });
        }
        return { ...built, messages };
    }

    async function run(mode = 'plain') {
        if (phase === 'generating') return;
        if ((mode === 'guided' || mode === 'revise') && !guidanceInput.value.trim()) {
            statusLine.textContent = 'Type your guidance in the Additional guidance box, then click Revise.';
            guidanceInput.focus();
            return;
        }
        const previousPhase = phase;
        let built;
        try {
            statusLine.textContent = 'Preparing prompt…';
            built = await buildMessages(mode);
        } catch (error) {
            statusLine.textContent = `Could not build the prompt: ${explainError(error)}`;
            return;
        }
        phase = 'generating';
        controller = new AbortController();
        outputBox.hidden = false;
        contentInput.readOnly = true;
        titleInput.readOnly = true;
        keywordsInput.readOnly = true;
        inputsSection.details.open = false;
        const base = 'Generating…' + (built.note ? ` ${built.note}` : '');
        reasoning.clear();
        statusLine.textContent = base;
        announcer.textContent = 'Generating.';
        renderButtons();
        try {
            const { text, aborted } = await send(built.messages, {
                ext,
                label: title,
                maxTokens: built.maxTokens,
                signal: controller.signal,
                onReasoning: answerBtn.listen(reasoning.listen(reasoningStatus((t) => { statusLine.textContent = t; }, base))),
                onUpdate: (partial) => {
                    const p = parse(partial);
                    // Keep the reader's place: replacing the text would otherwise jump to the end.
                    const scrollTop = contentInput.scrollTop;
                    const outer = popup.dlg.querySelector('.popup-content');
                    const outerTop = outer?.scrollTop ?? 0;
                    contentInput.value = p.content || partial;
                    contentInput.scrollTop = scrollTop;
                    if (outer) outer.scrollTop = outerTop;
                    if (fields.title && p.title) titleInput.value = p.title;
                },
            });
            if (!text.trim()) throw new Error(aborted ? 'Stopped before any text arrived.' : 'The API returned an empty response.');
            result = parse(text);
            if (mode !== 'revise') usedPrompt = built.plain;
            showResult(result);
            phase = 'review';
            statusLine.textContent = aborted ? 'Stopped. You can keep the partial text, edit it, or regenerate.' : 'Done. Review the text, then confirm or regenerate.' + (built.note ? ` ${built.note}` : '');
            announcer.textContent = aborted ? 'Generation stopped.' : 'Generation finished.';
        } catch (error) {
            console.error(`[${ext}] Generation failed`, error);
            const message = explainError(error);
            statusLine.textContent = `Generation failed: ${message}`;
            announcer.textContent = 'Generation failed.';
            toast(ext, 'error', message, { title: 'Generation failed' });
            phase = result ? 'review' : previousPhase === 'generating' ? 'input' : previousPhase;
            if (result) showResult(result);
            outputBox.hidden = !result;
        } finally {
            controller = null;
            answerBtn.hide();
            contentInput.readOnly = false;
            titleInput.readOnly = false;
            keywordsInput.readOnly = false;
            renderButtons();
        }
    }

    async function preview(mode = 'plain') {
        try {
            const built = await buildMessages(mode);
            await promptPreview(ext, built.messages);
        } catch (error) {
            toast(ext, 'error', explainError(error));
        }
    }

    async function editPrompt() {
        try {
            const built = await build(state);
            if (!built.key) return;
            await promptEditor(ext, { built, store: promptStore, help: promptHelp, note: promptNote });
            refreshBadge();
        } catch (error) {
            toast(ext, 'error', explainError(error));
        }
    }

    let discarding = false;
    function finish(ok) {
        confirmed = ok;
        discarding = !ok;
        popup.complete(ok ? POPUP_RESULT.AFFIRMATIVE : POPUP_RESULT.CANCELLED);
    }

    function renderButtons() {
        bar.replaceChildren();
        guidanceBox.hidden = phase !== 'review';
        const add = (...nodes) => bar.append(...nodes.filter(Boolean));
        if (phase === 'input') {
            add(
                button('Generate', { icon: 'fa-wand-magic-sparkles', kind: 'primary', onClick: () => run('plain') }),
                button('Preview prompt', { icon: 'fa-eye', onClick: () => preview() }),
                promptStore ? button('Edit prompt', { icon: 'fa-pen-to-square', onClick: editPrompt }) : null,
                button('Cancel', { icon: 'fa-xmark', onClick: () => finish(false) }),
            );
        } else if (phase === 'generating') {
            add(button('Stop', { icon: 'fa-stop', kind: 'danger', onClick: () => controller?.abort() }), answerBtn.el);
        } else {
            add(
                button(confirmLabel, { icon: 'fa-check', kind: 'primary', onClick: () => {
                    const r = currentResult();
                    if (!r.content) { statusLine.textContent = 'The text is empty.'; return; }
                    if (fields.title && !r.title) { statusLine.textContent = 'Please enter a title.'; titleInput.focus(); return; }
                    result = r;
                    finish(true);
                } }),
                button('Regenerate', { icon: 'fa-rotate', onClick: () => run(guidanceInput.value.trim() ? 'guided' : 'plain'), title: 'A fresh attempt. Uses your additional guidance, if you entered any.' }),
                button('Revise', { icon: 'fa-pen-to-square', onClick: () => run('revise'), title: 'Sends the current text back with your guidance and asks for a revision' }),
                button('Preview prompt', { icon: 'fa-eye', onClick: () => preview('plain') }),
                promptStore ? button('Edit prompt', { icon: 'fa-pen-to-square', onClick: editPrompt }) : null,
                button('Discard', { icon: 'fa-trash', kind: 'danger', onClick: async () => {
                    if (await confirm(ext, 'Discard this text?', 'The generated text will be lost.', { okButton: 'Discard', danger: true })) finish(false);
                } }),
            );
        }
    }

    let initialText = '';
    if (initialResult?.content) {
        result = { ...initialResult };
        showResult(result);
        initialText = contentInput.value;
        outputBox.hidden = false;
        inputsSection.details.open = false;
        phase = 'review';
        statusLine.textContent = 'The current text. Regenerate for a fresh attempt, or type Additional guidance and Revise to change this text. You can also edit it here.';
    }

    renderButtons();

    popup = new Popup(root, POPUP_TYPE.TEXT, '', {
        okButton: false,
        cancelButton: false,
        wide: true,
        large: false,
        allowVerticalScrolling: true,
        leftAlign: true,
        onClosing: async () => {
            if (confirmed || discarding) return true;
            if (phase === 'generating') controller?.abort();
            if (phase === 'review' && contentInput.value.trim() && contentInput.value !== initialText) {
                return await confirm(ext, 'Close without confirming?', 'The generated text will be lost.', { okButton: 'Close', cancelButton: 'Keep editing', danger: true });
            }
            return true;
        },
    });
    const shown = showPopup(popup, { ext, kind: 'generate' });
    if (autoStart) setTimeout(() => run('plain'), 50);
    await shown;
    if (!confirmed || !result) return null;
    return { state, result, prompt: usedPrompt };
}
