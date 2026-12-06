/**
 * Entry points (decisions D40–D43; conflicts C4, C5).
 *
 * - Input bar: one slot just right of the wand. Buttons register with a priority, so their order
 *   doesn't depend on load order; the user can reorder them. On a narrow screen the ones that
 *   don't fit fold into a "⋯" menu instead of squeezing the text box.
 * - Dock: one container above the chat input for bars (RPG Kit's overlay, the TTS Player Bar…).
 *   Bars register with a priority; the user can reorder and hide them.
 * - Wand menu: a helper for items in SillyTavern's standard markup.
 * - Slash commands: registration that checks for a clash first (keep existing names; bare
 *   names when unique; a prefix only to avoid a clash).
 * - Character actions (charactions.js): buttons extensions add to every character, shown in
 *   SillyTavern's group member list and character editor, and in other extensions' lists.
 */
import { ctx } from '../st.js';
import { LOG } from './util.js';
import { el, makeKeyboardAccessible } from './dom.js';
import { getGlobal, setGlobal, onSettingsChanged } from './settings.js';
import { answerNow, thinkingRequests } from './send.js';
import { button, ANSWER_NOW_LABEL, ANSWER_NOW_TITLE } from './dom.js';
import { toast } from './toast.js';

export { addCharacterAction, characterActions, characterActionButtons, refreshCharacterActions } from './charactions.js';

/* -------------------------------------------------------------- input slot -- */

const inputButtons = new Map(); // id → { ext, priority, element, label }
let slot = null;
let overflow = null;

function ensureSlot() {
    if (slot?.isConnected) return slot;
    const left = document.getElementById('leftSendForm');
    if (!left) return null;
    slot = document.getElementById('stf_input_slot') ?? el('div', { id: 'stf_input_slot', class: 'stf-input-slot' });
    overflow = slot.querySelector('.stf-input-more') ?? el('div', { class: 'stf-input-more', hidden: true }, [
        el('div', { class: 'stf-input-more-button menu_button fa-solid fa-ellipsis interactable', title: 'More buttons', attrs: { tabindex: '0', role: 'button', 'aria-haspopup': 'true', 'aria-label': 'More buttons' } }),
        el('div', { class: 'stf-input-more-menu', hidden: true, attrs: { role: 'menu' } }),
    ]);
    if (!overflow.dataset.wired) {
        overflow.dataset.wired = '1';
        const toggle = overflow.firstChild;
        const menu = overflow.lastChild;
        makeKeyboardAccessible(toggle, () => { menu.hidden = !menu.hidden; });
        document.addEventListener('pointerdown', (event) => { if (!overflow.contains(event.target)) menu.hidden = true; });
    }
    slot.append(overflow);
    const wand = document.getElementById('extensionsMenuButton');
    if (wand?.parentElement === left) wand.after(slot);
    else left.append(slot);
    new ResizeObserver(() => fitSlot()).observe(document.getElementById('send_form') ?? left);
    return slot;
}

function orderedInputs() {
    const order = getGlobal('inputOrder');
    return [...inputButtons.entries()].sort(([a, x], [b, y]) => {
        const ia = order.indexOf(a);
        const ib = order.indexOf(b);
        if (ia !== -1 || ib !== -1) return (ia === -1 ? 1e9 : ia) - (ib === -1 ? 1e9 : ib);
        return x.priority - y.priority || a.localeCompare(b);
    });
}

function layoutSlot() {
    if (!ensureSlot()) return;
    const menu = overflow.lastChild;
    for (const [, b] of orderedInputs()) slot.insertBefore(b.element, overflow);
    menu.replaceChildren();
    overflow.hidden = true;
    fitSlot();
}

/** Moves buttons into the "⋯" menu while the input bar is too narrow. */
function fitSlot() {
    if (!slot?.isConnected) return;
    const form = document.getElementById('send_form');
    const textarea = document.getElementById('send_textarea');
    const menu = overflow.lastChild;
    // Put everything back, then fold from the end while the text box is too narrow.
    for (const node of [...menu.children]) slot.insertBefore(node, overflow);
    overflow.hidden = true;
    if (!form || !textarea) return;
    const formWidth = form.getBoundingClientRect().width;
    if (!formWidth || !textarea.getBoundingClientRect().width) return; // not laid out yet
    const tooNarrow = () => textarea.getBoundingClientRect().width < Math.min(220, formWidth * 0.45);
    const items = orderedInputs().map(([, b]) => b.element).filter((n) => !n.hidden);
    while (items.length && tooNarrow()) {
        const last = items.pop();
        menu.prepend(last);
        overflow.hidden = false;
    }
}

/**
 * Adds a button to the input bar, right of the wand.
 * @param {{ ext: string, id: string, priority?: number, element: HTMLElement, label?: string }} b
 *   Lower priority goes further left (default 100). The element should be a menu_button.
 * @returns {() => void} Removes it.
 */
export function addInputButton({ ext, id, priority = 100, element, label = '' }) {
    element.dataset.stfInput = id;
    inputButtons.set(id, { ext, priority, element, label: label || element.title || id });
    layoutSlot();
    return () => {
        inputButtons.delete(id);
        element.remove();
        layoutSlot();
    };
}

/** Input-bar buttons in their current order: [{ id, ext, label }]. */
export const inputButtonList = () => orderedInputs().map(([id, b]) => ({ id, ext: b.ext, label: b.label }));

/* -------------------------------------------------------------------- dock -- */

const bars = new Map(); // id → { ext, priority, element, label }
let dock = null;

function ensureDock() {
    if (dock?.isConnected) return dock;
    const sheld = document.getElementById('form_sheld');
    const sendForm = document.getElementById('send_form');
    if (!sheld && !sendForm) return null;
    dock = document.getElementById('stf_dock') ?? el('div', { id: 'stf_dock', class: 'stf-dock' });
    if (sendForm?.parentElement) sendForm.parentElement.insertBefore(dock, sendForm);
    else sheld.prepend(dock);
    return dock;
}

function orderedBars() {
    const order = getGlobal('dockOrder');
    return [...bars.entries()].sort(([a, x], [b, y]) => {
        const ia = order.indexOf(a);
        const ib = order.indexOf(b);
        if (ia !== -1 || ib !== -1) return (ia === -1 ? 1e9 : ia) - (ib === -1 ? 1e9 : ib);
        return x.priority - y.priority || a.localeCompare(b);
    });
}

function layoutDock() {
    if (!ensureDock()) return;
    const hidden = new Set(getGlobal('dockHidden'));
    for (const [id, b] of orderedBars()) {
        dock.append(b.element);
        b.element.classList.toggle('stf-dock-hidden', hidden.has(id));
    }
}

/**
 * Adds a bar above the chat input. Lower priority sits higher (default 100).
 * @param {{ ext: string, id: string, priority?: number, element: HTMLElement, label?: string }} b
 * @returns {() => void} Removes it.
 */
export function addDockBar({ ext, id, priority = 100, element, label = '' }) {
    element.dataset.stfDock = id;
    bars.set(id, { ext, priority, element, label: label || id });
    layoutDock();
    return () => {
        bars.delete(id);
        element.remove();
    };
}

/** Bars above the chat input in their current order: [{ id, ext, label, hidden }]. */
export function dockBarList() {
    const hidden = new Set(getGlobal('dockHidden'));
    return orderedBars().map(([id, b]) => ({ id, ext: b.ext, label: b.label, hidden: hidden.has(id) }));
}

onSettingsChanged(({ key }) => {
    if (key === 'dockOrder' || key === 'dockHidden') layoutDock();
    if (key === 'inputOrder') layoutSlot();
});

/** Moves a dock bar or input button one place (dir -1 up/left, +1 down/right) and saves the order. */
export function moveEntry(kind, id, dir) {
    const list = kind === 'dock' ? orderedBars().map(([x]) => x) : orderedInputs().map(([x]) => x);
    const i = list.indexOf(id);
    const j = i + dir;
    if (i === -1 || j < 0 || j >= list.length) return;
    [list[i], list[j]] = [list[j], list[i]];
    setGlobal(kind === 'dock' ? 'dockOrder' : 'inputOrder', list);
}

export function setDockHidden(id, hide) {
    const set = new Set(getGlobal('dockHidden'));
    if (hide) set.add(id); else set.delete(id);
    setGlobal('dockHidden', [...set]);
}

/* --------------------------------------------------------------- wand menu -- */

/**
 * Adds an item to the wand (extensions) menu in SillyTavern's own markup.
 * @returns {HTMLElement}
 */
export function addWandItem({ id, label, icon: iconName = 'fa-puzzle-piece', onClick }) {
    const menu = document.getElementById('extensionsMenu');
    if (!menu) return null;
    document.getElementById(id)?.remove();
    const item = el('div', { id, class: 'list-group-item flex-container flexGap5 interactable', attrs: { tabindex: '0', role: 'listitem' } }, [
        el('div', { class: `fa-fw fa-solid ${iconName} extensionsMenuExtensionButton` }),
        el('span', { text: label }),
    ]);
    makeKeyboardAccessible(item, () => {
        document.getElementById('extensionsMenu')?.classList.remove('show');
        onClick();
    });
    menu.append(item);
    return item;
}

/* ---------------------------------------------------------- slash commands -- */

/** Whether a slash command name (or alias) is already taken. */
export function isCommandTaken(name) {
    const commands = ctx().SlashCommandParser?.commands ?? {};
    return Object.hasOwn(commands, String(name).toLowerCase());
}

/**
 * Registers a slash command unless the name is taken (then it warns and returns false).
 * props are SlashCommand.fromProps() props.
 */
export function registerCommand(ext, props) {
    const { SlashCommandParser, SlashCommand } = ctx();
    if (!SlashCommandParser?.addCommandObject || !SlashCommand?.fromProps) return false;
    if (isCommandTaken(props.name)) {
        console.warn(LOG, `${ext}: /${props.name} is already taken by another command; not registered.`);
        return false;
    }
    try {
        SlashCommandParser.addCommandObject(SlashCommand.fromProps(props));
        return true;
    } catch (error) {
        console.warn(LOG, `${ext}: could not register /${props.name}`, error);
        return false;
    }
}


/* --------------------------------------------------------------- answer now -- */

/** Answer now for whatever is thinking (the chat's first); says so when nothing is. */
export function answerNowAnywhere() {
    const n = answerNow();
    if (!n) toast('Extension Framework', 'info', 'Nothing is thinking right now.');
    return n;
}

/**
 * An input-bar style Answer now button that shows only while something is thinking (a chat reply
 * or an extension request) and answers it. For an extension to put in the input bar with
 * addInputButton (UI Additions does, by default).
 * @returns {HTMLButtonElement}
 */
export function answerNowInputButton() {
    const b = button(ANSWER_NOW_LABEL, { icon: 'fa-forward-fast', iconOnly: true, title: ANSWER_NOW_TITLE, onClick: () => answerNowAnywhere() });
    b.classList.add('stf-answer-now', 'stf-answer-now--input');
    const sync = () => {
        const hide = thinkingRequests().length === 0;
        if (b.hidden === hide) return;
        b.hidden = hide;
        if (b.isConnected) fitSlot(); // the slot makes room for it (or gives the room back)
    };
    document.addEventListener('stframework:thinking', sync);
    sync();
    return b;
}
