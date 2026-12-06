/**
 * Prompt templates (decisions D33–D35).
 *
 * - Placeholders are {{name}} (lowercase letters and _). SillyTavern's own macros ({{char}},
 *   {{user}} and the rest) are reserved and left for SillyTavern; the editor says which is which.
 * - A template the user never edited is stored as nothing (null), so improved defaults reach
 *   them; Reset goes back to the current default (D35).
 * - Every editor can preview the filled-in prompt (D34).
 */
import { el, field, section } from './dom.js';
import { form, promptPreview } from './dialogs.js';
import { toast } from './toast.js';

/** SillyTavern macro names a template placeholder must never use. */
export const RESERVED = new Set(['char', 'user', 'persona', 'charIfNotGroup', 'group', 'model', 'input', 'lastMessage', 'original', 'time', 'date', 'random', 'roll', 'idle_duration', 'description', 'personality', 'scenario', 'mesExamples', 'system', 'trim']);

/** Fills placeholders once (values are never re-scanned); unknown ones stay as they are. */
export function fillParts(template, parts) {
    return String(template ?? '')
        .replace(/\{\{([a-z_]+)\}\}/g, (match, name) => (Object.hasOwn(parts, name) && !RESERVED.has(name) ? String(parts[name] ?? '') : match))
        .replace(/\n{3,}/g, '\n\n')
        .trim();
}

/** Fills placeholders in two passes (a value may contain further placeholders). */
export function fillTemplate(template, vars) {
    let out = String(template ?? '');
    for (let pass = 0; pass < 2; pass++) {
        out = out.replace(/\{\{([a-z_]+)\}\}/g, (match, name) => (Object.hasOwn(vars, name) && !RESERVED.has(name) ? String(vars[name] ?? '') : match));
    }
    return out;
}

/** A { system, user } template plus parts → chat messages. */
export function composeMessages(template, parts) {
    const messages = [];
    const system = fillParts(template.system, parts);
    if (system) messages.push({ role: 'system', content: system });
    messages.push({ role: 'user', content: fillParts(template.user, parts) });
    return messages;
}

/**
 * A prompt as plain text: every placeholder filled except {{context}}, which is filled from the
 * current context choice each time it's used.
 * @param {{ key?: string, template: {system:string,user:string}, parts: object }} built
 * @param {{ get: (key:string) => any }|null} [store] Edited templates.
 */
export function plainPrompt(built, store = null) {
    const template = (store && built.key && store.get(built.key)) || built.template;
    const parts = { ...built.parts, context: '{{context}}' };
    return { system: fillParts(template.system, parts), user: fillParts(template.user, parts) };
}

/**
 * Edits a full { system, user } prompt. Live parts stay as {{placeholders}}.
 * @param {string} ext
 * @param {object} p
 * @param {{ key: string, template: {system:string,user:string}, parts: object }} p.built
 * @param {{ get: Function, set: Function, clear: Function }} p.store Where edited prompts are kept.
 * @param {Record<string, string>} [p.help] What each placeholder stands for.
 * @param {string} [p.note] Where the edited prompt is used.
 * @returns {Promise<'save'|'reset'|null>}
 */
export async function promptEditor(ext, { built, store, help = {}, note = '' }) {
    const current = store.get(built.key) ?? built.template;
    const systemInput = el('textarea', { class: 'text_pole stf-prompt-area', rows: 8, value: current.system ?? '' });
    const userInput = el('textarea', { class: 'text_pole stf-prompt-area', rows: 16, value: current.user ?? '' });
    const available = Object.keys(built.parts).filter((k) => Object.hasOwn(help, k));
    const legend = el('ul', { class: 'stf-legend' }, available.map((k) => el('li', {}, [el('code', { text: `{{${k}}}` }), ` ${help[k]}`])));
    const warning = el('div', { class: 'stf-hint stf-warning', attrs: { 'aria-live': 'polite' } });
    const checkMissing = () => {
        const text = systemInput.value + userInput.value;
        const missing = Object.keys(built.parts).filter((k) => (built.template.system + built.template.user).includes(`{{${k}}}`) && !text.includes(`{{${k}}}`));
        warning.textContent = missing.length ? `Not used in your prompt: ${missing.map((m) => `{{${m}}}`).join(', ')}. That information won't be sent.` : '';
    };
    systemInput.addEventListener('input', checkMissing);
    userInput.addEventListener('input', checkMissing);
    checkMissing();
    const content = el('div', {}, [
        note ? el('p', { class: 'stf-hint', text: note }) : null,
        el('p', { class: 'stf-hint', text: 'Parts in {{double braces}} are filled in fresh each time. {{char}}, {{user}} and SillyTavern\'s other macros are left for SillyTavern.' }),
        field('System prompt', systemInput).wrap,
        field('User prompt', userInput).wrap,
        warning,
        available.length ? section('Placeholders you can use', legend, { open: false }).details : null,
    ]);
    const title = store.get(built.key) ? 'Edit prompt (custom)' : 'Edit prompt';
    let choice;
    do {
        choice = await form(ext, title, content, [
            { id: 'save', label: 'Save', icon: 'fa-floppy-disk', kind: 'primary' },
            { id: 'preview', label: 'Preview filled-in prompt', icon: 'fa-eye' },
            { id: 'reset', label: 'Reset to default', icon: 'fa-rotate-left', kind: 'danger' },
            { id: 'cancel', label: 'Cancel', icon: 'fa-xmark' },
        ], { kind: 'prompt-editor', player: false });
        if (choice === 'preview') await promptPreview(ext, composeMessages({ system: systemInput.value, user: userInput.value }, built.parts));
    } while (choice === 'preview');
    if (choice === 'save') {
        store.set(built.key, { system: systemInput.value, user: userInput.value });
        toast(ext, 'success', 'Prompt saved.');
        return 'save';
    }
    if (choice === 'reset') {
        store.clear(built.key);
        toast(ext, 'info', 'Prompt reset to the default.');
        return 'reset';
    }
    return null;
}
