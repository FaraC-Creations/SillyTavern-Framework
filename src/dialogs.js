/**
 * Windows and dialogs (decisions D14, D15).
 *
 * Every window is a SillyTavern Popup (a native <dialog>: focus trapping, Escape to close,
 * stacking), sized in em from the extension's interface size, and movable and resizable.
 *
 * Button wording (D15): verbs ("Delete", "Generate"), Cancel last. A destructive button gets
 * kind: 'danger' and never takes Enter by default.
 */
import { ctx } from '../st.js';
import { el, button } from './dom.js';
import { domId, formatNumber } from './util.js';
import { get as setting, set as setSetting, onSettingsChanged, SCALE_MIN, SCALE_MAX } from './settings.js';
import { makeWindowControls } from './windows.js';
import { createPlayer } from './tts.js';
import { countTokens } from './tokens.js';

const roots = new Map(); // root element → ext

function applyScale(root, ext) {
    root.style.setProperty('--stf-scale', String(setting(ext, 'scale')));
}

onSettingsChanged(({ key }) => {
    if (key !== 'scale') return;
    for (const [root, ext] of roots) {
        if (!root.isConnected && root.dataset.mounted) { roots.delete(root); continue; }
        applyScale(root, ext);
    }
});

/**
 * A root element for an extension's window or panel: themed, sized by its interface size.
 * Put everything of a window inside one.
 */
export function makeRoot(ext, extraClass = '') {
    const root = el('div', { class: ['stf-root', extraClass], dataset: { ext } });
    applyScale(root, ext);
    roots.set(root, ext);
    requestAnimationFrame(() => { if (root.isConnected) root.dataset.mounted = '1'; });
    return root;
}

function popupApi() {
    const { Popup, POPUP_TYPE, POPUP_RESULT } = ctx();
    return { Popup, POPUP_TYPE, POPUP_RESULT };
}

/**
 * A dialog's top bar: the title in a header strip. The window moves by it (no grip).
 * Extra elements (badges, small buttons) go after the title.
 */
export function dialogHeader(title, ...extra) {
    return el('div', { class: 'stf-dialog-header' }, [el('h3', { class: 'stf-dialog-title', text: title }), ...extra]);
}

/** The window's top bar: its header strip, or a leading title promoted into one. */
function topBar(dlg) {
    const root = dlg.querySelector('.stf-root');
    if (!root) return null;
    const bar = root.querySelector(':scope > .stf-dialog-header, :scope > .stf-shell-header');
    if (bar) return bar;
    const first = root.firstElementChild;
    if (first && (first.tagName === 'H3' || first.classList.contains('stf-gen-title'))) {
        const strip = el('div', { class: 'stf-dialog-header' });
        first.classList.add('stf-dialog-title');
        first.replaceWith(strip);
        strip.append(first);
        return strip;
    }
    return null;
}

/**
 * Makes the top bar a real header: moved out of the scrolling content to the top of the window,
 * flush with its top, left and right edges (the window's own padding is taken back with
 * negative margins), with the window's rounded top corners. It stays in an stf-root of its own,
 * so it keeps the extension's interface size.
 */
function mountTopBar(dlg, bar, ext) {
    if (!bar || bar.parentElement?.classList.contains('stf-topbar')) return;
    const holder = makeRoot(ext, 'stf-topbar');
    bar.replaceWith(holder); // keep its place until it's moved
    holder.append(bar);
    dlg.prepend(holder);
    const cs = getComputedStyle(dlg);
    holder.style.margin = `-${cs.paddingTop} -${cs.paddingRight} 0 -${cs.paddingLeft}`;
    holder.style.width = 'auto';
    holder.style.borderTopLeftRadius = cs.borderTopLeftRadius;
    holder.style.borderTopRightRadius = cs.borderTopRightRadius;
}

/**
 * Shows a SillyTavern popup as a framework window: movable and resizable.
 * A window with a top bar (a dialog header, or a title at the top, which becomes one) moves by
 * it; only a window without one gets a move grip. A window with a top bar closes with an × at
 * the right of the bar (like Escape), not with a separate Close button at the bottom.
 * @param {any} popup A SillyTavern Popup.
 * @param {{ ext: string, kind: string, dragArea?: HTMLElement|null, grip?: boolean, keyTarget?: HTMLElement|null, closable?: boolean }} o
 * @returns {Promise<any>} The popup's result.
 */
export function showPopup(popup, { ext, kind, dragArea = null, grip = true, keyTarget = null, closable = true }) {
    popup.dlg.classList.add('stf-dialog');
    const shown = popup.show();
    const area = dragArea ?? topBar(popup.dlg);
    if (area && (area.classList.contains('stf-dialog-header') || area.classList.contains('stf-shell-header'))) mountTopBar(popup.dlg, area, ext);
    // The × in the header (the generator windows have theirs among their header tools).
    if (closable && area?.classList.contains('stf-dialog-header') && !area.querySelector(':scope > .stf-dialog-close')) {
        const close = button('Close', { icon: 'fa-xmark', iconOnly: true, onClick: () => popup.completeCancelled() });
        close.classList.add('stf-dialog-close');
        area.append(close);
    }
    makeWindowControls(popup.dlg, { ext, kind, dragArea: area, grip, keyTarget: keyTarget ?? area });
    return shown;
}

/** Smaller / larger buttons for a window's header. They set this extension's own size. */
export function scaleControls(ext) {
    const label = el('span', { class: 'stf-scale-value', attrs: { 'aria-live': 'polite' } });
    const update = () => { label.textContent = `${Math.round(setting(ext, 'scale') * 100)}%`; };
    update();
    const off = onSettingsChanged(({ key }) => { if (key === 'scale') { if (!label.isConnected && label.dataset.mounted) off(); else update(); } });
    requestAnimationFrame(() => { label.dataset.mounted = '1'; });
    const step = (d) => {
        const next = Math.round((setting(ext, 'scale') + d) * 10) / 10;
        setSetting(ext, 'scale', Math.min(SCALE_MAX, Math.max(SCALE_MIN, next)));
    };
    return el('div', { class: 'stf-scale', attrs: { role: 'group', 'aria-label': 'Interface size' } }, [
        button('Smaller interface', { icon: 'fa-magnifying-glass-minus', iconOnly: true, onClick: () => step(-0.1) }),
        label,
        button('Larger interface', { icon: 'fa-magnifying-glass-plus', iconOnly: true, onClick: () => step(0.1) }),
    ]);
}

/**
 * A large window with a header (title, size buttons, close), a body and a footer.
 * It moves by its header; the title takes the arrow keys.
 * @returns {{ root, header, body, footer, popup, closed: Promise<any>, close: (o?: { instant?: boolean }) => Promise<void> }}
 */
export function openShell({ ext, title, icon, onClose, kind = null, player = true }) {
    const { Popup, POPUP_TYPE } = popupApi();
    const root = makeRoot(ext, 'stf-shell');
    const titleId = domId('stft');
    const header = el('div', { class: 'stf-shell-header' }, [
        el('h2', { id: titleId, class: 'stf-shell-title' }, [icon ? el('i', { class: `fa-solid ${icon}`, attrs: { 'aria-hidden': 'true' } }) : null, ` ${title}`]),
        el('div', { class: 'stf-shell-tools' }),
    ]);
    const body = el('div', { class: 'stf-shell-body' });
    const footer = el('div', { class: 'stf-shell-footer' });
    if (player) footer.append(createPlayer());
    root.append(header, body, footer);
    root.setAttribute('aria-labelledby', titleId);

    let popup;
    const closeButton = button('Close', { icon: 'fa-xmark', iconOnly: true, onClick: () => popup.completeCancelled() });
    header.querySelector('.stf-shell-tools').append(scaleControls(ext), closeButton);

    popup = new Popup(root, POPUP_TYPE.TEXT, '', {
        okButton: false,
        cancelButton: false,
        large: true,
        allowVerticalScrolling: true,
        leftAlign: true,
        animation: 'fast',
        onClose: async () => {
            roots.delete(root);
            await onClose?.();
        },
    });
    popup.dlg.classList.add('stf-dialog--shell');
    const windowKind = kind ?? 'shell-' + String(title).toLowerCase().replace(/[^a-z0-9]+/g, '-');
    const closed = showPopup(popup, { ext, kind: windowKind, dragArea: header, grip: false, keyTarget: header.querySelector('.stf-shell-title') });
    /** Closes the window; instant skips the animation (when another window takes over). */
    const close = ({ instant = false } = {}) => {
        if (instant) {
            popup.dlg.classList.remove('popup--animation-fast', 'popup--animation-slow');
            popup.dlg.classList.add('popup--animation-none');
        }
        return popup.completeCancelled();
    };
    return { root, header, body, footer, popup, closed, close };
}

function headerContent(ext, title, text) {
    const root = makeRoot(ext, 'stf-small');
    root.append(dialogHeader(title));
    if (text) root.append(el('p', { text }));
    return root;
}

/**
 * Asks a yes/no question. Name the action on the button: confirm(ext, 'Delete this draft?', '…', { okButton: 'Delete', danger: true }).
 * @returns {Promise<boolean>}
 */
export async function confirm(ext, title, text, { okButton = 'OK', cancelButton = 'Cancel', danger = false } = {}) {
    const { Popup, POPUP_TYPE, POPUP_RESULT } = popupApi();
    const root = headerContent(ext, title, text);
    const popup = new Popup(root, POPUP_TYPE.CONFIRM, null, {
        okButton, cancelButton, allowVerticalScrolling: true,
        onClose: () => roots.delete(root),
    });
    if (danger) {
        popup.okButton?.classList.add('stf-btn--danger');
        // Enter must not confirm a destructive action.
        popup.dlg.addEventListener('keydown', (event) => {
            if (event.key === 'Enter' && !(event.target instanceof HTMLTextAreaElement)) event.stopPropagation();
        }, true);
    }
    const result = await showPopup(popup, { ext, kind: 'confirm' });
    return result === POPUP_RESULT.AFFIRMATIVE;
}

/** Asks for a line (or rows) of text. Resolves to the text, '' if emptied, or null if cancelled. */
export async function ask(ext, title, text, defaultValue = '', { rows = 1, okButton = 'OK', cancelButton = 'Cancel' } = {}) {
    const { Popup, POPUP_TYPE } = popupApi();
    const root = headerContent(ext, title, text);
    const popup = new Popup(root, POPUP_TYPE.INPUT, defaultValue, {
        rows, okButton, cancelButton, allowVerticalScrolling: true, onClose: () => roots.delete(root),
    });
    const value = await showPopup(popup, { ext, kind: 'input' });
    if (value === '') return '';
    return value ? String(value) : null;
}

/** Shows content with a Close button. With a title, it gets a top bar. */
export async function info(ext, content, { title = null, wide = true, kind = 'info' } = {}) {
    const { Popup, POPUP_TYPE } = popupApi();
    const root = makeRoot(ext, 'stf-info');
    if (title) root.append(dialogHeader(title));
    root.append(content);
    // With a title, the × in its header closes it; without one, a Close button does.
    const popup = new Popup(root, POPUP_TYPE.TEXT, '', { okButton: title ? false : 'Close', cancelButton: false, wide, allowVerticalScrolling: true, leftAlign: true, onClose: () => roots.delete(root) });
    return await showPopup(popup, { ext, kind });
}

/**
 * A dialog with form content and its own buttons. Resolves with the id of the button used,
 * or null (Escape).
 * @param {string} ext
 * @param {string} title
 * @param {HTMLElement} content
 * @param {{ id: string, label: string, icon?: string, kind?: string, validate?: () => boolean|Promise<boolean> }[]} buttons
 * @param {{ wide?: boolean, kind?: string, onClosing?: (chosen: string|null) => boolean|Promise<boolean>, extraButtons?: HTMLElement[], beforeButtons?: HTMLElement|null, player?: boolean }} [o]
 *   extraButtons: buttons that act without closing (e.g. Regenerate).
 */
export async function form(ext, title, content, buttons, { wide = true, kind = 'form', onClosing = null, extraButtons = [], beforeButtons = null, player = true } = {}) {
    const { Popup, POPUP_TYPE, POPUP_RESULT } = popupApi();
    const root = makeRoot(ext, 'stf-form');
    root.append(dialogHeader(title), content);
    let chosen = null;
    let popup;
    const bar = el('div', { class: 'stf-button-bar' });
    for (const b of buttons) {
        bar.append(button(b.label, {
            icon: b.icon, kind: b.kind,
            onClick: async () => {
                if (b.validate && !(await b.validate())) return;
                chosen = b.id;
                popup.complete(POPUP_RESULT.AFFIRMATIVE);
            },
        }));
    }
    if (extraButtons.length) bar.append(el('span', { class: 'stf-bar-gap' }), ...extraButtons);
    root.append(...[player ? createPlayer() : null, beforeButtons, bar].filter(Boolean));
    popup = new Popup(root, POPUP_TYPE.TEXT, '', {
        okButton: false, cancelButton: false, wide, allowVerticalScrolling: true, leftAlign: true,
        onClosing: onClosing ? async () => await onClosing(chosen) : undefined,
        onClose: () => roots.delete(root),
    });
    await showPopup(popup, { ext, kind });
    return chosen;
}

/** Shows the exact messages that would be sent. */
export async function promptPreview(ext, messages) {
    const list = el('div', { class: 'stf-preview' });
    let totalText = '';
    for (const m of messages) {
        totalText += m.content + '\n';
        list.append(el('div', { class: 'stf-preview-msg' }, [
            el('div', { class: 'stf-preview-role', text: String(m.role).toUpperCase() }),
            el('pre', { class: 'stf-preview-text', text: m.content }),
        ]));
    }
    const tokens = await countTokens(totalText);
    await info(ext, el('div', {}, [
        el('p', { class: 'stf-hint', text: `${messages.length} message(s), about ${formatNumber(tokens)} tokens. This is exactly what will be sent, apart from your connection's own settings (model, temperature, etc.).` }),
        list,
    ]), { title: 'Prompt preview', kind: 'preview' });
}

