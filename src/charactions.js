/**
 * Character actions: small buttons that extensions add to every character, shown the same way
 * wherever characters are listed.
 *
 * - An extension registers an action once (icon, label, state, onClick).
 * - The framework puts the buttons in SillyTavern's own places: each member of the group member
 *   list (right panel) and the character editor's button row.
 * - Other extensions that list characters (UI Additions' group panel and character pop-up) ask
 *   for the buttons with characterActionButtons(avatar) and redraw on 'stframework:character-actions'.
 *
 * A button shows its state: plain (nothing set up), set up (normal), on (accent colour, pressed).
 */
import { ctx } from '../st.js';
import { LOG } from './util.js';
import { el } from './dom.js';

const EVENT = 'stframework:character-actions';
const ROW_BOX = 'stf-char-actions';

/** id → { ext, id, icon, label, priority, state, onClick } */
const actions = new Map();
let installed = false;

/**
 * Adds a character action.
 * @param {{ ext: string, id: string, icon: string, label: string, priority?: number,
 *   state?: (avatar: string) => ({ on?: boolean, configured?: boolean, title?: string } | null),
 *   onClick: (avatar: string, event: Event) => void }} def
 * @returns {() => void} Removes it.
 */
export function addCharacterAction(def) {
    if (!def?.id || typeof def.onClick !== 'function') throw new Error('addCharacterAction: needs an id and onClick.');
    actions.set(def.id, { priority: 100, icon: 'fa-puzzle-piece', label: def.id, ...def });
    install();
    refreshCharacterActions();
    return () => {
        actions.delete(def.id);
        refreshCharacterActions();
    };
}

/** The registered actions, in priority order. */
export function characterActions() {
    return [...actions.values()].sort((a, b) => a.priority - b.priority || a.id.localeCompare(b.id));
}

function stateOf(action, avatar) {
    try {
        return action.state?.(avatar) ?? {};
    } catch (error) {
        console.warn(LOG, `Character action ${action.id}: state failed`, error);
        return {};
    }
}

/**
 * One button for an action and a character.
 * @param {object} action
 * @param {string | (() => string)} avatar The character, or a function that gives it at click time.
 * @param {{ className?: string, tag?: string, label?: boolean }} [o] label: show the action's name too.
 */
function actionButton(action, avatar, { className = '', tag = 'button', label = false } = {}) {
    const current = () => (typeof avatar === 'function' ? avatar() : avatar);
    const node = el(tag, {
        class: `stf-char-action ${className}`.trim(),
        dataset: { action: action.id },
        attrs: tag === 'button' ? { type: 'button' } : { role: 'button', tabindex: '0' },
    }, [el('i', { class: `fa-solid ${action.icon}`, attrs: { 'aria-hidden': 'true' } }), label ? el('span', { text: action.label }) : null]);
    const activate = (event) => {
        event.preventDefault();
        event.stopPropagation();
        const who = current();
        if (!who) return;
        try {
            action.onClick(who, event);
        } catch (error) {
            console.error(LOG, `Character action ${action.id} failed`, error);
        }
    };
    node.addEventListener('click', activate);
    node.addEventListener('keydown', (event) => {
        if (event.key === 'Enter' || event.key === ' ') activate(event);
    });
    // Keep the click from reaching SillyTavern's own row handlers (e.g. opening the character).
    node.addEventListener('pointerdown', (event) => event.stopPropagation());
    paint(node, action, current());
    return node;
}

/** Shows an action's state on its button. */
function paint(node, action, avatar) {
    const s = avatar ? stateOf(action, avatar) : {};
    node.classList.toggle('stf-char-action--set', !!s.configured);
    node.classList.toggle('stf-char-action--on', !!s.on);
    node.setAttribute('aria-pressed', String(!!s.on));
    const title = s.title || action.label;
    node.title = title;
    node.setAttribute('aria-label', action.label);
    node.hidden = !avatar;
}

/**
 * The buttons of every registered action for a character, for an extension's own character list.
 * @param {string} avatar
 * @param {{ className?: string, tag?: string, label?: boolean }} [o] label: show each action's name too.
 * @returns {HTMLElement[]}
 */
export function characterActionButtons(avatar, o = {}) {
    return characterActions().map((action) => actionButton(action, avatar, o));
}

/** Redraws the buttons everywhere (after an action's state changed). */
export function refreshCharacterActions() {
    if (!installed) return;
    decorateGroupMembers(true);
    decorateEditor(true);
    document.dispatchEvent(new CustomEvent(EVENT));
}

/* ------------------------------------------------- SillyTavern's own places -- */

/** The avatar of a row in SillyTavern's group member list. */
function rowAvatar(row) {
    const viaJquery = globalThis.jQuery ? globalThis.jQuery(row).data('id') : null;
    return String(viaJquery ?? row.getAttribute('data-id') ?? '') || null;
}

/** Puts the buttons on each member of SillyTavern's group member list (not the add list). */
function decorateGroupMembers(redraw = false) {
    const list = document.getElementById('rm_group_members');
    if (!list) return;
    for (const row of list.querySelectorAll('.group_member')) {
        const avatar = rowAvatar(row);
        let box = row.querySelector(`:scope .${ROW_BOX}`);
        if (!actions.size) {
            box?.remove();
            continue;
        }
        if (box && !redraw && box.dataset.avatar === avatar) continue;
        const icons = row.querySelector('.group_member_icon');
        if (!icons || !avatar) continue;
        if (!box) {
            box = el('div', { class: `${ROW_BOX} ${ROW_BOX}--row` });
            icons.prepend(box);
        }
        box.dataset.avatar = avatar;
        box.replaceChildren(...characterActions().map((a) => actionButton(a, avatar, { tag: 'div', className: 'stf-char-action--row fa-lg' })));
    }
}

/** The character open in SillyTavern's character editor, or null (a new character). */
function editorAvatar() {
    const value = document.getElementById('avatar_url_pole')?.value;
    if (!value) return null;
    return ctx().characters?.some((ch) => ch.avatar === value) ? value : null;
}

/** Puts the buttons in the character editor's button row. */
function decorateEditor(redraw = false) {
    const block = document.querySelector('#form_create .form_create_bottom_buttons_block');
    if (!block) return;
    let box = block.querySelector(`:scope > .${ROW_BOX}`);
    if (!actions.size) {
        box?.remove();
        return;
    }
    const avatar = editorAvatar();
    if (!box) {
        box = el('div', { class: `${ROW_BOX} ${ROW_BOX}--editor` });
        block.prepend(box);
        redraw = true;
    }
    if (!redraw && box.dataset.avatar === String(avatar ?? '')) return;
    box.dataset.avatar = String(avatar ?? '');
    box.hidden = !avatar;
    box.replaceChildren(...characterActions().map((a) => actionButton(a, editorAvatar, { tag: 'div', className: 'menu_button stf-char-action--editor' })));
}

function install() {
    if (installed) return;
    installed = true;
    let queued = false;
    const later = () => {
        if (queued) return;
        queued = true;
        requestAnimationFrame(() => {
            queued = false;
            decorateGroupMembers();
            decorateEditor();
        });
    };
    // SillyTavern redraws its member list itself: decorate after it does. (Only rows coming and
    // going are watched, not every change inside them.)
    const watch = () => {
        const list = document.getElementById('rm_group_members');
        if (list) new MutationObserver(later).observe(list, { childList: true, subtree: true });
        // The editor's character can change without a change we see (its hidden avatar field):
        // check again when the pointer or focus comes to the editor's buttons. Nothing watches the
        // editor while you type in it.
        const block = document.querySelector('#form_create .form_create_bottom_buttons_block');
        if (block) {
            block.addEventListener('pointerenter', () => decorateEditor());
            block.addEventListener('focusin', () => decorateEditor());
        }
    };
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', watch, { once: true });
    else watch();
    const { eventSource, eventTypes } = ctx();
    for (const name of ['CHAT_CHANGED', 'GROUP_UPDATED', 'CHARACTER_EDITED', 'CHARACTER_PAGE_LOADED', 'CHARACTER_EDITOR_OPENED', 'CHARACTER_DELETED']) {
        if (eventTypes?.[name]) eventSource.on(eventTypes[name], () => setTimeout(() => { decorateGroupMembers(true); decorateEditor(true); document.dispatchEvent(new CustomEvent(EVENT)); }, 0));
    }
    later();
}
