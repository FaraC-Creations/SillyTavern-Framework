/**
 * Prompt hooks and "in the story" runs (conflicts C2, C3, C7).
 *
 * Prompt hooks: extensions that change SillyTavern's outgoing Chat Completion prompt register
 * here instead of listening to CHAT_COMPLETION_PROMPT_READY themselves. The framework runs them
 * in a fixed order (priority, then extension name), not load order. A hook can claim messages
 * (by index, before any hook removes or inserts messages, or by the message object), and later
 * hooks must not change a claimed message.
 *
 * Story runs: an extension sending an "in the story" request (the Toolbox's tools) says who the
 * run is about, so other extensions can decide what to add. RPG Kit uses this for sheets: a
 * sheet set to "Only on my turn" goes in when the run is about that character or persona.
 */
import { ctx, personaId } from '../st.js';
import { LOG } from './util.js';

const hooks = [];
let installed = false;

function install() {
    if (installed) return;
    const { eventSource, eventTypes } = ctx();
    if (!eventSource || !eventTypes?.CHAT_COMPLETION_PROMPT_READY) return;
    installed = true;
    eventSource.on(eventTypes.CHAT_COMPLETION_PROMPT_READY, (data) => {
        if (!Array.isArray(data?.chat)) return;
        const claimed = new WeakMap();
        const run = currentRun();
        for (const h of [...hooks].sort((a, b) => a.priority - b.priority || a.ext.localeCompare(b.ext))) {
            const api = {
                messages: data.chat,
                dryRun: !!data.dryRun,
                run,
                /** Claims a message (an index or the message itself) so later hooks leave it alone. */
                claim(m) { const msg = typeof m === 'number' ? data.chat[m] : m; if (msg) claimed.set(msg, h.ext); },
                /** Which extension claimed a message, or null. */
                claimedBy(m) { const msg = typeof m === 'number' ? data.chat[m] : m; return (msg && claimed.get(msg)) ?? null; },
                /** Whether this hook may change the message. */
                mayChange(m) { const by = api.claimedBy(m); return !by || by === h.ext; },
            };
            try {
                h.fn(api, data);
            } catch (error) {
                console.error(LOG, `Prompt hook of ${h.ext} failed`, error);
            }
        }
    });
}

/**
 * Registers a prompt hook.
 * @param {{ ext: string, priority?: number, fn: (api: object, data: object) => void }} hook
 *   Lower priority runs first (default 100).
 * @returns {() => void} Removes the hook.
 */
export function addPromptHook({ ext, priority = 100, fn }) {
    install();
    const h = { ext, priority, fn };
    hooks.push(h);
    return () => {
        const i = hooks.indexOf(h);
        if (i !== -1) hooks.splice(i, 1);
    };
}

/* --------------------------------------------------------------- story runs -- */

let current = null;

/**
 * Starts an "in the story" run. Call end() when the request is done.
 * @param {object} o
 * @param {string} o.ext Who sends it.
 * @param {string} [o.tool] Which tool or feature.
 * @param {{ kind: 'character'|'persona', id?: string }[]} [o.about] Who it is about (its subject); a persona without an id is the current one.
 * @param {'user'|'system'|'assistant'} [o.spokenAs] The prompt's role. 'user' makes it about the persona.
 * @param {{ kind: 'character'|'persona'|'narrator', id?: string }|null} [o.postedAs] Who posts the result in the chat.
 * @returns {{ end: () => void }}
 */
export function beginStoryRun({ ext, tool = '', about = [], spokenAs = 'system', postedAs = null }) {
    const persona = personaId();
    // A persona without an id is the current one.
    const people = about.map((p) => (p?.kind === 'persona' && !p.id ? { ...p, id: persona } : p)).filter((p) => p?.id);
    if (spokenAs === 'user' && persona) people.push({ kind: 'persona', id: persona });
    if (postedAs?.kind === 'persona' && persona) people.push({ kind: 'persona', id: postedAs.id ?? persona });
    if (postedAs?.kind === 'character' && postedAs.id) people.push({ kind: 'character', id: postedAs.id });
    const run = Object.freeze({ ext, tool, about: Object.freeze(people), spokenAs, postedAs, started: Date.now() });
    current = run;
    return { end() { if (current === run) current = null; } };
}

/** The story run in progress, or null. */
export function currentRun() {
    return current;
}

/** Whether the run in progress is about this character (avatar) or persona (avatar id). */
export function runIsAbout(kind, id) {
    return !!current?.about.some((p) => p.kind === kind && p.id === id);
}
