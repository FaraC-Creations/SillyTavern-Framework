/**
 * Element builders (decision D16).
 *
 * Text always goes in as text, never as HTML: names, lorebook entries and AI output can
 * contain "<" and must never run as markup. There is deliberately no `html` option.
 * Form pieces use SillyTavern's own classes (menu_button, text_pole, checkbox_label), so
 * they follow the user's theme (D8).
 */
import { domId } from './util.js';

/**
 * Creates an element.
 * props: class (string or array), text, attrs (object), on (object of listeners), dataset,
 * style (string or object), on<Event> functions, and any element property (value, checked,
 * type, id, title, disabled…); other keys (aria-label, data-id, for…) become attributes. `value` is
 * applied after children, so a <select> can pick its option.
 * @param {string} tag
 * @param {object} [props]
 * @param {(Node|string|number|null|undefined|false)[]|Node|string} [children]
 */
export function el(tag, props = {}, children = []) {
    const node = document.createElement(tag);
    let value;
    for (const [key, v] of Object.entries(props || {})) {
        if (v === undefined || v === null) continue;
        switch (key) {
            case 'class': node.className = Array.isArray(v) ? v.filter(Boolean).join(' ') : v; break;
            case 'text': node.textContent = v; break;
            case 'html': throw new Error('Extension Framework: el() does not take html. Build the content as elements.');
            case 'attrs': for (const [a, x] of Object.entries(v)) if (x !== undefined && x !== null && x !== false) node.setAttribute(a, x === true ? '' : String(x)); break;
            case 'on': for (const [ev, fn] of Object.entries(v)) node.addEventListener(ev, fn); break;
            case 'dataset': Object.assign(node.dataset, v); break;
            case 'style': if (typeof v === 'string') node.style.cssText = v; else Object.assign(node.style, v); break;
            case 'value': value = v; break;
            default:
                if (key.startsWith('on') && typeof v === 'function') node.addEventListener(key.slice(2).toLowerCase(), v);
                else if (key in node) node[key] = v;
                else if (v !== false) node.setAttribute(key, v === true ? '' : String(v)); // aria-*, data-*, for…
        }
    }
    const list = Array.isArray(children) ? children.flat(Infinity) : [children];
    for (const child of list) {
        if (child === null || child === undefined || child === false) continue;
        node.append(child instanceof Node ? child : document.createTextNode(String(child)));
    }
    if (value !== undefined) node.value = String(value);
    return node;
}

/** The Toolbox's call style: h(tag, props, ...children). */
export const h = (tag, props = {}, ...children) => el(tag, props, children);

/** A Font Awesome icon, hidden from screen readers. */
export function icon(name) {
    return el('i', { class: `fa-solid ${name}`, attrs: { 'aria-hidden': 'true' } });
}

/**
 * A themed button. kind: '' | 'primary' | 'danger'. iconOnly: the label becomes the tooltip
 * and screen-reader name.
 */
export function button(label, { icon: iconName = null, onClick = null, title = null, kind = '', disabled = false, iconOnly = false } = {}) {
    const b = el('button', {
        type: 'button',
        class: ['menu_button', 'stf-btn', kind ? `stf-btn--${kind}` : '', iconOnly ? 'stf-btn--icon' : ''],
        title: title ?? (iconOnly ? label : null),
        disabled,
        attrs: { 'aria-label': iconOnly ? label : null },
    });
    if (iconName) b.append(icon(iconName));
    if (!iconOnly) b.append(el('span', { text: label }));
    if (onClick) b.addEventListener('click', onClick);
    return b;
}

/** A label tied to its input, with an optional hint linked for screen readers. Returns { wrap, input }. */
export function field(label, input, { hint = null, inline = false } = {}) {
    if (!input.id) input.id = domId('stff');
    const hintId = hint ? domId('stfh') : null;
    if (hintId) input.setAttribute('aria-describedby', hintId);
    const wrap = el('div', { class: ['stf-field', inline ? 'stf-field--inline' : ''] }, [
        el('label', { attrs: { for: input.id }, text: label }),
        input,
        hint ? el('small', { id: hintId, class: 'stf-hint', text: hint }) : null,
    ]);
    return { wrap, input };
}

export function textInput(value = '', { placeholder = '', onInput = null } = {}) {
    const input = el('input', { type: 'text', class: 'text_pole', value: value ?? '', placeholder });
    if (onInput) input.addEventListener('input', () => onInput(input.value));
    return input;
}

export function textArea(value = '', { rows = 3, placeholder = '', onInput = null } = {}) {
    const input = el('textarea', { class: 'text_pole', rows, value: value ?? '', placeholder });
    if (onInput) input.addEventListener('input', () => onInput(input.value));
    return input;
}

/** A checkbox with its label. Returns { wrap, input }. */
export function checkbox(label, checked, onChange, { hint = null, title = '' } = {}) {
    const input = el('input', { type: 'checkbox', checked: !!checked });
    input.addEventListener('change', () => onChange?.(input.checked));
    const wrap = el('label', { class: 'checkbox_label stf-check' }, [input, el('span', { text: label })]);
    if (title) wrap.title = title;
    if (hint) wrap.append(el('small', { class: 'stf-hint', text: hint }));
    return { wrap, input };
}

/** A dropdown from [{ value, label, disabled? }]. */
export function select(options, value, onChange) {
    const s = el('select', { class: 'text_pole' });
    for (const opt of options) {
        const o = el('option', { value: opt.value, text: opt.label });
        if (opt.disabled) o.disabled = true;
        if (String(opt.value) === String(value ?? '')) o.selected = true;
        s.append(o);
    }
    if (onChange) s.addEventListener('change', () => onChange(s.value));
    return s;
}

/** A collapsible section (<details>), keyboard accessible. Returns { details, body }. */
export function section(title, content, { open = false, className = '' } = {}) {
    const d = el('details', { class: ['stf-section', className], open });
    d.append(el('summary', { class: 'stf-section-title' }, [el('span', { text: title })]));
    const body = el('div', { class: 'stf-section-body' });
    if (content) body.append(...(Array.isArray(content) ? content : [content]).filter((x) => x !== null && x !== undefined && x !== false));
    d.append(body);
    return { details: d, body };
}

/** A visually hidden live region that announces changes to screen readers. */
export function liveRegion(politeness = 'polite') {
    return el('div', { class: 'stf-sr-only', attrs: { 'aria-live': politeness, role: 'status' } });
}

/** Copies text; false if the browser refused (the caller can select it instead). */
export async function copyText(text) {
    try {
        await Promise.race([navigator.clipboard.writeText(text), new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), 1000))]);
        return true;
    } catch {
        return false;
    }
}

/** Makes a non-button element act like a button (Enter and Space). */
export function makeKeyboardAccessible(node, onActivate) {
    node.setAttribute('tabindex', '0');
    node.setAttribute('role', 'button');
    node.addEventListener('click', onActivate);
    node.addEventListener('keydown', (event) => {
        if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault();
            onActivate();
        }
    });
}

/**
 * A reasoning box: the model's reasoning ("thinking") for a request, shown wherever the result
 * appears. Hidden until there is reasoning, always starts collapsed, and follows new text while
 * it is open (unless the reader scrolled up). Continues of the reasoning (Extension Framework →
 * Continue unfinished reasoning) add to the same box. Text goes in as text, never as HTML.
 *
 * Wire it to a request with `listen`: `send(msgs, { onReasoning: box.listen(myStatus) })`.
 * Call `clear()` when a new run starts. In the chat, SillyTavern's own reasoning block is used
 * instead (it follows SillyTavern's Auto-Expand setting).
 * @param {{ label?: string, className?: string }} [o]
 * @returns {{ el: HTMLDetailsElement, set: (text: string) => void, clear: () => void,
 *   track: (r: object) => void, listen: (fn?: Function) => Function, readonly text: string }}
 */
export function reasoningBox({ label = 'Reasoning', className = '' } = {}) {
    const count = el('span', { class: 'stf-reasoning-count' });
    const body = el('div', { class: 'stf-reasoning-text', attrs: { tabindex: '0', role: 'log', 'aria-label': label } });
    const details = el('details', { class: ['stf-reasoning', className], hidden: true }, [
        el('summary', { class: 'stf-reasoning-title' }, [icon('fa-lightbulb'), el('span', { text: label }), count]),
        body,
    ]);
    let text = '';
    let continued = 0;
    const words = (t) => (String(t).match(/\S+/g) ?? []).length;
    const render = () => {
        const n = words(text);
        const parts = [`${n.toLocaleString()} ${n === 1 ? 'word' : 'words'}`];
        if (continued) parts.push(`continued ${continued}×`);
        count.textContent = `(${parts.join(', ')})`;
        details.hidden = !text;
        if (!details.open) { body.textContent = text; return; }
        // Follow new text while open, unless the reader has scrolled up.
        const atEnd = body.scrollHeight - body.scrollTop - body.clientHeight < 24;
        body.textContent = text;
        if (atEnd) body.scrollTop = body.scrollHeight;
    };
    const api = {
        el: details,
        get text() { return text; },
        /** Shows this reasoning (all of it so far). */
        set(value) {
            const v = String(value ?? '').trim();
            if (v === text) return;
            text = v;
            render();
        },
        /** Empties, hides and collapses the box (a new run). */
        clear() {
            text = '';
            continued = 0;
            details.open = false;
            render();
        },
        /** Takes a send()/sendInStory() onReasoning report. */
        track(r) {
            if (!r) return;
            if (r.phase === 'thinking' && r.text) api.set(r.text);
            else if (r.phase === 'continue') {
                continued = Math.max(continued, Number(r.attempt) || continued + 1);
                if (r.text) text = String(r.text).trim();
                render();
            }
        },
        /** An onReasoning handler that fills this box and passes the report on to `fn`. */
        listen(fn) {
            return (r) => {
                try { api.track(r); } catch (error) { console.warn('[Extension Framework]', error); }
                fn?.(r);
            };
        },
    };
    details.addEventListener('toggle', () => { if (details.open) { body.textContent = text; body.scrollTop = body.scrollHeight; } });
    return api;
}

export const ANSWER_NOW_LABEL = 'Answer now';
export const ANSWER_NOW_TITLE = 'Stop the reasoning and ask for the answer from it right away (reasoning off, the reasoning so far included)';

/**
 * An Answer now button for a window's own button bar, next to its Stop. Shown only while the
 * request is thinking (a send()/sendInStory() 'thinking' report that can be answered); hidden as
 * soon as the answer starts, on a retry, or when `hide()` is called (the run ended).
 * Wire it like the reasoning box: `onReasoning: btn.listen(box.listen(status))`.
 * @param {{ className?: string, iconOnly?: boolean }} [o]
 * @returns {{ el: HTMLButtonElement, listen: (fn?: Function) => Function, track: (r: object) => void, hide: () => void }}
 */
export function answerNowButton({ className = '', iconOnly = false } = {}) {
    let answer = null;
    const b = button(ANSWER_NOW_LABEL, { icon: 'fa-forward-fast', title: ANSWER_NOW_TITLE, iconOnly, onClick: () => {
        const go = answer;
        api.hide();
        try { go?.(); } catch (error) { console.warn('[Extension Framework]', error); }
    } });
    b.classList.add('stf-answer-now');
    if (className) b.classList.add(...String(className).split(/\s+/).filter(Boolean));
    b.hidden = true;
    const api = {
        el: b,
        track(r) {
            if (!r) return;
            if (r.phase === 'thinking' && typeof r.answerNow === 'function') { answer = r.answerNow; b.hidden = false; }
            else if (r.phase !== 'thinking' && r.phase !== 'waiting') api.hide();
        },
        hide() { answer = null; b.hidden = true; },
        listen(fn) {
            return (r) => {
                try { api.track(r); } catch (error) { console.warn('[Extension Framework]', error); }
                fn?.(r);
            };
        },
    };
    return api;
}
