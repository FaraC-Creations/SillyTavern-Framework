/**
 * The Extension Framework drawer, and the matching controls for each extension's drawer
 * (decisions D17, D19). All drawers go in the left column.
 */
import { el, button, field, checkbox, select } from './dom.js';
import { get, set, getDefault, setDefault, usesDefault, getGlobal, setGlobal, onSettingsChanged, resetWindowGeometry, SCALE_MIN, SCALE_MAX, REASONING_KEYS } from './settings.js';
import { REASONING_MODES, getChatCompletionProfiles } from './send.js';
import { dockBarList, inputButtonList, moveEntry, setDockHidden } from './entry.js';
import { lastAction, undoLast } from './undo.js';
import { BASE_SECONDS } from './toast.js';

/** The left settings column (where every drawer goes). */
export function settingsColumn() {
    return document.getElementById('extensions_settings') ?? document.getElementById('extensions_settings2');
}

/** A standard drawer: { drawer, content }. */
export function drawer(id, title) {
    // SillyTavern hides .inline-drawer-content until it's opened, so the layout goes on an inner box
    // (a display rule on the drawer content itself kept every drawer open).
    const content = el('div', { class: 'stf-drawer-content' });
    const node = el('div', { id, class: 'stf-drawer' }, [
        el('div', { class: 'inline-drawer' }, [
            el('div', { class: 'inline-drawer-toggle inline-drawer-header' }, [
                el('b', { text: title }),
                el('div', { class: 'inline-drawer-icon fa-solid fa-circle-chevron-down down' }),
            ]),
            el('div', { class: 'inline-drawer-content' }, [content]),
        ]),
    ]);
    return { drawer: node, content };
}

const pct = (v) => `${Math.round(v * 100)}%`;

function profileOptions(current) {
    const profiles = getChatCompletionProfiles();
    const out = [{ value: '', label: 'Current connection' }, ...profiles.map((p) => ({ value: p.id, label: `Profile: ${p.name}` }))];
    if (current && !profiles.some((p) => p.id === current)) out.push({ value: current, label: 'Missing profile (choose another)' });
    return out;
}

/** A control for one shared setting; read() gives the value to show, write(v) stores it. */
function controlFor(key, read, write) {
    if (key === 'scale') {
        const value = el('span', { class: 'stf-scale-value' });
        const input = el('input', { type: 'range', class: 'stf-range', min: SCALE_MIN * 100, max: SCALE_MAX * 100, step: 5, attrs: { 'aria-label': 'Interface size' } });
        const show = () => { input.value = String(Math.round(read() * 100)); value.textContent = pct(read()); };
        input.addEventListener('input', () => { write(Number(input.value) / 100); value.textContent = `${input.value}%`; });
        show();
        return { node: el('div', { class: 'stf-scale-row' }, [input, value]), input, show };
    }
    if (key === 'reasoningMode') {
        const input = select(REASONING_MODES, read(), (v) => write(v));
        return { node: input, input, show: () => { input.value = read(); } };
    }
    if (key === 'profileId') {
        const input = select(profileOptions(read()), read(), (v) => write(v));
        const refill = () => {
            const v = read();
            input.replaceChildren(...profileOptions(v).map((o) => el('option', { value: o.value, text: o.label })));
            input.value = v;
        };
        input.addEventListener('pointerdown', refill);
        input.addEventListener('focus', refill);
        return { node: input, input, show: refill };
    }
    if (key === 'reviewBeforePosting') {
        const box = checkbox('Review before posting', read(), (v) => write(v));
        return { node: box.wrap, input: box.input, show: () => { box.input.checked = !!read(); } };
    }
    if (key === 'retryAfterReasoning') {
        const box = checkbox('Retry after failed reasoning', read() !== false, (v) => write(v));
        return { node: box.wrap, input: box.input, show: () => { box.input.checked = read() !== false; } };
    }
    if (key === 'reasoningExtra' || key === 'reasoningContinues' || key === 'reasoningCutoff') {
        const max = key === 'reasoningCutoff' ? 100 : null;
        const input = el('input', { type: 'number', class: 'text_pole', min: 0, ...(max ? { max } : {}), step: key === 'reasoningExtra' ? 100 : 1, value: String(read()) });
        input.addEventListener('change', () => {
            let v = Math.max(0, Math.round(Number(input.value) || 0));
            if (max) v = Math.min(max, v);
            input.value = String(v);
            write(v);
        });
        return { node: input, input, show: () => { input.value = String(read()); } };
    }
    throw new Error(`No control for ${key}`);
}

const LABELS = {
    scale: ['Interface size', 'On this device.'],
    reasoningMode: ['Reasoning', 'Off where possible: Z.ai (GLM), DeepSeek and Moonshot skip thinking; other providers get a high reasoning effort lowered to Low. Low: only the effort is lowered. Same as chat: your chat settings. Never affects your chat replies.'],
    profileId: ['Connection', 'Current connection, or a Chat Completion profile from the Connection Manager extension.'],
    reviewBeforePosting: [null, 'Show results for review before they are posted to the chat.'],
    reasoningExtra: ['Extra tokens for reasoning', 'Added to the response length when the model may still think. If a provider refuses the larger length, the request is retried once without it.'],
    reasoningContinues: ['Continue unfinished reasoning', 'Times to ask a model that reasoned but gave no answer to carry on reasoning from where it stopped (0 = never). The new reasoning is added to the same reasoning box.'],
    retryAfterReasoning: [null, 'If the model reasons but gives no answer (usually it ran out of room while thinking), the request is sent again with reasoning off and its reasoning included, asking for only the answer. Comes after any continues.'],
    reasoningCutoff: ['Retry when little room is left after reasoning (%)', 'When the reasoning ends with less than this share of the response length left for the answer, the response is stopped before any of the answer appears and the retry above asks for the answer without reasoning (0 = never). Needs streaming. Requests for a short answer (a name, a choice) are exempt. Unfinished reasoning goes to the continues instead.'],
};

/**
 * The shared settings for an extension's own drawer: each with "Use framework default".
 * @param {string} ext
 * @param {('scale'|'reasoningMode'|'profileId'|'reviewBeforePosting')[]} keys The ones this extension uses.
 */
export function overrideControls(ext, keys, { hints = true } = {}) {
    const wrap = el('div', { class: 'stf-overrides' });
    for (const key of keys) {
        const c = controlFor(key, () => get(ext, key), (v) => set(ext, key, v));
        const followBox = checkbox('Use framework default', usesDefault(ext, key), (on) => {
            set(ext, key, on ? undefined : get(ext, key));
            sync();
        });
        followBox.wrap.classList.add('stf-follow');
        const sync = () => {
            const follows = usesDefault(ext, key);
            followBox.input.checked = follows;
            c.input.disabled = follows;
            c.node.classList.toggle('stf-following', follows);
            c.show();
        };
        onSettingsChanged(({ key: k }) => { if (k === key) sync(); });
        sync();
        const [label, hint] = LABELS[key];
        const row = el('div', { class: 'stf-override', attrs: { 'data-key': key } }, [
            label ? el('div', { class: 'stf-override-label', text: label }) : null,
            c.node,
            followBox.wrap,
            hint && hints ? el('small', { class: 'stf-hint', text: hint }) : null,
        ]);
        wrap.append(row);
    }
    return wrap;
}

/**
 * An extension drawer's Reasoning group: the reasoning mode (unless the extension sets it per
 * feature) and the reasoning settings, each with "Use framework default". Short: the full
 * explanations are in the Extension Framework drawer. The little-room cutoff is greyed out while
 * this extension's retry is off.
 * @param {string} ext
 * @param {{ mode?: boolean }} [o] mode: include the reasoning mode (default true).
 */
export function reasoningControls(ext, { mode = true } = {}) {
    const keys = [...(mode ? ['reasoningMode'] : []), ...REASONING_KEYS];
    const rows = overrideControls(ext, keys, { hints: false });
    // Under the group's "Reasoning" heading the mode row is "Reasoning mode" (no doubled label).
    const modeLabel = rows.querySelector('[data-key="reasoningMode"] .stf-override-label');
    if (modeLabel) modeLabel.textContent = 'Reasoning mode';
    const cutRow = rows.querySelector('[data-key="reasoningCutoff"]');
    cutRow?.classList.add('stf-cutoff');
    const syncCut = () => {
        if (!cutRow) return;
        const on = get(ext, 'retryAfterReasoning') !== false;
        cutRow.classList.toggle('stf-off', !on);
        cutRow.title = on ? '' : 'Turn on "Retry after failed reasoning" to use this.';
        const input = cutRow.querySelector('input[type="number"]');
        if (input && !on) input.disabled = true;
        else if (input) input.disabled = usesDefault(ext, 'reasoningCutoff');
    };
    onSettingsChanged(({ ext: e, key }) => { if ((e === ext || e === null) && (key === 'retryAfterReasoning' || key === 'reasoningCutoff')) syncCut(); });
    syncCut();
    return el('div', { class: 'stf-reasoning-group' }, [
        el('h4', { text: 'Reasoning' }),
        el('small', { class: 'stf-hint', text: 'These reasoning settings are explained in more detail in the Extension Framework drawer above.' }),
        rows,
    ]);
}

function orderList(kind, title, hint) {
    const host = el('div', { class: 'stf-order' });
    const render = () => {
        const items = kind === 'dock' ? dockBarList() : inputButtonList();
        host.replaceChildren(el('h4', { text: title }), el('small', { class: 'stf-hint', text: hint }));
        if (!items.length) { host.append(el('div', { class: 'stf-hint', text: 'None yet.' })); return; }
        items.forEach((item, i) => {
            host.append(el('div', { class: 'stf-order-row' }, [
                el('span', { class: 'stf-order-label', text: `${item.label} (${item.ext})` }),
                button('Move up', { icon: 'fa-arrow-up', iconOnly: true, disabled: i === 0, onClick: () => moveEntry(kind, item.id, -1) }),
                button('Move down', { icon: 'fa-arrow-down', iconOnly: true, disabled: i === items.length - 1, onClick: () => moveEntry(kind, item.id, 1) }),
                kind === 'dock' ? checkbox('Hidden', item.hidden, (v) => setDockHidden(item.id, v)).wrap : null,
            ]));
        });
    };
    onSettingsChanged(({ key }) => { if (['dockOrder', 'dockHidden', 'inputOrder'].includes(key)) render(); });
    host.addEventListener('pointerenter', render);
    render();
    return host;
}

/** Builds the Extension Framework drawer. */
export function buildFrameworkDrawer({ version, modules, notices = [] }) {
    const column = settingsColumn();
    if (!column || document.getElementById('stf_settings')) return null;
    const { drawer: node, content } = drawer('stf_settings', 'Extension Framework');

    /** A framework default, as a row (each extension's drawer can use its own value instead). */
    const defaultRow = (key, ownLabel = null) => {
        const c = controlFor(key, () => getDefault(key), (v) => setDefault(key, v));
        onSettingsChanged(({ ext, key: k }) => { if (!ext && k === key) c.show(); });
        const [baseLabel, hint] = LABELS[key];
        const label = ownLabel ?? baseLabel;
        return el('div', { class: 'stf-override', attrs: { 'data-key': key } }, [label ? el('div', { class: 'stf-override-label', text: label }) : null, c.node, hint ? el('small', { class: 'stf-hint', text: hint }) : null]);
    };
    // All reasoning settings are in the Reasoning section below.
    const defaults = el('div', { class: 'stf-overrides' }, ['scale', 'profileId', 'reviewBeforePosting'].map((key) => defaultRow(key)));
    const reasoningDefault = el('div', { class: 'stf-overrides' }, [defaultRow('reasoningMode', 'Reasoning for extension requests')]);

    // Toast durations: one slider for everyone (D29).
    const toastValue = el('span', { class: 'stf-scale-value' });
    const toastSlider = el('input', { type: 'range', class: 'stf-range', min: 0, max: 3, step: 0.25, value: String(getGlobal('toastScale')), attrs: { 'aria-label': 'Notification duration' } });
    const showToast = () => {
        const v = Number(toastSlider.value);
        toastValue.textContent = v === 0 ? 'Off (errors only)' : `${v}×`;
    };
    toastSlider.addEventListener('input', () => { setGlobal('toastScale', Number(toastSlider.value)); showToast(); });
    showToast();
    const base = BASE_SECONDS;


    // Stalled responses: waits in seconds (0 = never), and what to do.
    const seconds = (key) => {
        const input = el('input', { type: 'number', class: 'text_pole', min: 0, step: 10, value: String(getGlobal(key)) });
        input.addEventListener('change', () => { const v = Math.max(0, Math.round(Number(input.value) || 0)); input.value = String(v); setGlobal(key, v); });
        return input;
    };
    const stallAction = select([
        { value: 'retry', label: 'Retry once, then stop' },
        { value: 'stop', label: 'Stop' },
    ], getGlobal('stallAction'), (v) => setGlobal('stallAction', v));
    // The reasoning settings: framework defaults (each extension's drawer can use its own).
    const reasoningRows = el('div', { class: 'stf-overrides' }, REASONING_KEYS.map((key) => defaultRow(key)));
    const cutRow = reasoningRows.children[REASONING_KEYS.indexOf('reasoningCutoff')];
    cutRow.classList.add('stf-cutoff');
    // The little-room cutoff ends in the retry, so it does nothing (and is greyed out) while the retry is off.
    const syncCutoff = () => {
        const on = getDefault('retryAfterReasoning') !== false;
        const input = cutRow.querySelector('input');
        if (input) input.disabled = !on;
        cutRow.classList.toggle('stf-off', !on);
        cutRow.title = on ? '' : 'Turn on "Retry after failed reasoning" to use this.';
    };
    onSettingsChanged(({ ext, key }) => { if (!ext && key === 'retryAfterReasoning') syncCutoff(); });
    syncCutoff();
    const chatRetry = checkbox('Also for chat messages', getGlobal('chatReasoningRetry') === true, (v) => setGlobal('chatReasoningRetry', v), {
        hint: 'Continues, the retry and the cutoff (with the defaults above) also apply to a character\'s reply, swipe or continue in the chat: when it comes back with only thinking, or (with streaming) when its thinking ends with too little room left. New thinking goes into the message\'s own reasoning block; the answer fills the message. Chat Completion only. Answer now works on chat replies either way.',
    });

    const undoLabel = el('small', { class: 'stf-hint' });
    const undoButton = button('Undo last create or save', { icon: 'fa-rotate-left', onClick: async () => { await undoLast(); refreshUndo(); } });
    const refreshUndo = () => {
        const a = lastAction();
        undoLabel.textContent = a ? `Can undo: ${a.label} (${a.ext}).` : 'Nothing to undo.';
        undoButton.disabled = !a;
    };
    node.addEventListener('pointerenter', refreshUndo);
    document.addEventListener('stframework:undo-changed', refreshUndo);
    refreshUndo();

    content.append(
        el('p', { class: 'stf-hint', text: 'These are the defaults for every extension that uses the framework. Each extension\'s own drawer can use its own value instead.' }),
        defaults,
        el('h4', { text: 'Notifications' }),
        el('div', { class: 'stf-scale-row' }, [toastSlider, toastValue]),
        el('small', { class: 'stf-hint', text: `How long notifications stay: info ${base.info} s, success ${base.success} s, warning ${base.warning} s, error ${base.error} s, times this. Errors always stay at least ${base.error} s.` }),
        el('h4', { text: 'Reasoning' }),
        el('small', { class: 'stf-hint', text: 'Defaults for every extension; each extension\'s drawer can use its own values. Answer now (in the Extensions menu, and on a window\'s buttons while the AI is thinking) stops the reasoning and asks for the answer from it right away.' }),
        reasoningDefault,
        reasoningRows,
        chatRetry.wrap,
        el('h4', { text: 'Stalled responses' }),
        el('small', { class: 'stf-hint', text: 'When the AI stops responding, extension requests give up after these waits (seconds; 0 = never). A long answer that keeps arriving is never cut off.' }),
        field('Wait for the first response', seconds('stallFirst'), { hint: 'With streaming. Some reasoning models think silently for a minute or more before anything arrives.' }).wrap,
        field('Wait when the response goes quiet', seconds('stallQuiet'), { hint: 'With streaming, once the response has started.' }).wrap,
        field('Time limit without streaming', seconds('stallTotal'), { hint: 'Without streaming there is no way to tell a slow answer from a stalled one, so this is the whole request.' }).wrap,
        field('When a response stalls', stallAction, { hint: 'Whatever text had arrived is kept, as with Stop.' }).wrap,
        orderList('dock', 'Bars above the chat input', 'Top to bottom.'),
        orderList('input', 'Buttons beside the wand', 'Left to right. On a narrow screen, the last ones fold into a ⋯ menu.'),
        el('h4', { text: 'Windows' }),
        button('Reset window positions and sizes', { icon: 'fa-arrows-to-dot', onClick: () => resetWindowGeometry() }),
        el('small', { class: 'stf-hint', text: 'Positions and sizes are remembered on this device only.' }),
        el('h4', { text: 'Undo' }),
        undoLabel,
        undoButton,
        ...notices.map((n) => el('p', { class: 'stf-notice', text: n })),
        el('small', { class: 'stf-hint stf-version', text: `Version ${version}. Modules: ${Object.entries(modules).map(([k, v]) => `${k} ${v}`).join(', ')}.` }),
    );
    column.append(node);
    return node;
}
