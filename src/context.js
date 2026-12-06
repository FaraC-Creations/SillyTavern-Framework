/**
 * "Context sent to the AI" (decisions D31, D32).
 *
 * What a focused request can send alongside its prompt: lorebook entries, character and persona
 * cards, and the recent chat. Includes the panel to choose it, trimming to fit the model, and
 * entry-level lorebook choice:
 *
 * - Selecting a lorebook opens a pop-up listing all its entries, with Select all, Deselect all
 *   and Back to defaults. Any entry can be ticked, including inactive ones.
 * - Defaults: for a feature related to the current chat, enabled constant entries plus entries
 *   that would trigger if a message were sent now; otherwise only enabled constant entries.
 *   "Would trigger" = a keyword (and secondary-key) match against recent chat within the entry's
 *   scan depth, honouring case and whole-word settings. No probability, groups, timed effects
 *   or recursion: those are only known when a message is actually sent.
 * - Each feature says whether it is related to the current chat (the `related` option).
 * - Only changes from the default are stored: options.picks[book] = { on: [uids], off: [uids] }.
 *   Everything else follows the live default, so newly triggered or newly added entries are
 *   picked up.
 * - Trimming (when over budget): oldest chat first, then triggered entries, then constant
 *   entries; hand-ticked entries go last.
 */
import { ctx, worldInfo, powerUser, personaId } from '../st.js';
import { LOG, debounce, formatNumber } from './util.js';
import { el, field, checkbox, section, select, liveRegion, button } from './dom.js';
import { estimateTokens, countTokens } from './tokens.js';
import { errorMessage } from './errors.js';
import { get as setting, set as setSetting, usesDefault } from './settings.js';
import { getChatCompletionProfiles } from './send.js';
import { form } from './dialogs.js';
import { stripSpeechSection } from './parse.js';

export const DEFAULT_CONTEXT = Object.freeze({
    books: [],          // lorebook names chosen in the panel
    picks: {},          // book → { on: [uid], off: [uid] }: changes from the default entry selection
    chars: [],          // character avatars
    personas: [],       // persona avatars
    chat: false,
    chatMessages: 20,
    includeSpeech: false,
});

/** Fills in missing fields; keeps any extra fields a host adds. */
export function normalizeContextOptions(opts) {
    const raw = opts || {};
    const out = { ...structuredClone(DEFAULT_CONTEXT), ...raw };
    for (const k of ['books', 'chars', 'personas']) if (!Array.isArray(out[k])) out[k] = [];
    if (!out.picks || typeof out.picks !== 'object') out.picks = {};
    for (const [book, p] of Object.entries(out.picks)) {
        out.picks[book] = { on: Array.isArray(p?.on) ? p.on.map(String) : [], off: Array.isArray(p?.off) ? p.off.map(String) : [] };
    }
    delete out.constantOnly; // replaced by entry-level choice
    out.chatMessages = Math.max(0, Math.round(Number(out.chatMessages) || 0));
    // Per-person parts (entityParts): { key: ['char:<avatar>' | 'persona:<avatar>', …] }.
    const parts = out.parts && typeof out.parts === 'object' ? out.parts : {};
    out.parts = Object.fromEntries(Object.entries(parts).filter(([, l]) => Array.isArray(l)).map(([k, l]) => [k, [...new Set(l.filter((x) => typeof x === 'string'))]]));
    return out;
}

/* ----------------------------------------------------------------- sources -- */

const pu = () => powerUser.power_user ?? ctx().powerUserSettings ?? {};

/** The current persona's avatar id (its key in SillyTavern's persona list), or null. */
export const currentPersona = () => personaId();

export function hasOpenChat() {
    const c = ctx();
    return !!c.getCurrentChatId?.() && Array.isArray(c.chat);
}

export function lorebookNames() {
    return [...(worldInfo.world_names || [])].sort((a, b) => a.localeCompare(b));
}

function substitute(text, charName, personaName = null) {
    const c = ctx();
    try {
        return c.substituteParams(String(text ?? ''), personaName ?? c.name1, charName);
    } catch {
        return String(text ?? '');
    }
}

/** Removes reasoning blocks and markup from chat text. */
export function stripMarkup(text) {
    return String(text)
        .replace(/<(think|thinking|reasoning)>[\s\S]*?<\/\1>/gi, '')
        .replace(/<[^>]+>/g, '')
        .replace(/\n{3,}/g, '\n\n')
        .trim();
}

/** Visible persona and character messages only, oldest first: [{ name, text }]. */
export function getCleanChatMessages(limit) {
    if (!hasOpenChat() || limit <= 0) return [];
    const c = ctx();
    const messages = [];
    for (const m of c.chat) {
        if (!m || m.is_system) continue;
        if (m.extra?.type === 'narrator') continue;
        const text = String(m.mes ?? '').trim();
        if (!text) continue;
        messages.push({ name: m.name || (m.is_user ? c.name1 : c.name2), text });
    }
    return messages.slice(-limit);
}

/** A character's card as context text. */
export function characterCard(character, personaName = null) {
    const name = character.name;
    const data = character.data || {};
    const parts = [`### ${name}`];
    const description = data.description ?? character.description;
    const personality = data.personality ?? character.personality;
    const scenario = data.scenario ?? character.scenario;
    if (description) parts.push(substitute(description, name, personaName).trim());
    if (personality) parts.push(`Personality: ${substitute(personality, name, personaName).trim()}`);
    if (scenario) parts.push(`Scenario: ${substitute(scenario, name, personaName).trim()}`);
    return parts.join('\n');
}

/** A persona's card as context text, or null. */
export function personaCard(avatar, { includeSpeech = false } = {}) {
    const name = pu().personas?.[avatar];
    if (!name) return null;
    let description = String(pu().persona_descriptions?.[avatar]?.description ?? '').trim();
    if (!includeSpeech) description = stripSpeechSection(description);
    return `### ${name} (persona)\n${substitute(description, ctx().name2, name).trim() || '(no description)'}`;
}

/** Lorebooks bound to a character (main and additional) or a persona. */
export async function boundLorebooks({ character = null, persona = null } = {}) {
    const books = [];
    const c = ctx();
    if (character) {
        const index = c.characters.findIndex((x) => x.avatar === character);
        if (index !== -1) {
            try { await c.unshallowCharacter?.(String(index)); } catch { /* shallow data is enough */ }
            const ch = c.characters[index];
            if (ch?.data?.extensions?.world) books.push(ch.data.extensions.world);
            const fileName = String(ch.avatar || '').replace(/\.[^.]+$/, '');
            const extra = worldInfo.world_info?.charLore?.find((e) => e.name === fileName);
            books.push(...(extra?.extraBooks ?? []));
        }
    }
    if (persona) {
        const lore = pu().persona_descriptions?.[persona]?.lorebook;
        if (lore) books.push(lore);
    }
    const names = worldInfo.world_names || [];
    return [...new Set(books)].filter((b) => names.includes(b));
}

/* ------------------------------------------------------ lorebook entries -- */

export function entryTitle(entry) {
    return entry.comment || (Array.isArray(entry.key) && entry.key.length ? entry.key.join(', ') : `Entry ${entry.uid}`);
}

/** All entries of a lorebook, highest order first ([] if it can't be read). */
export async function loadEntries(name) {
    try {
        const data = await worldInfo.loadWorldInfo(name);
        return Object.values(data?.entries ?? {}).filter(Boolean).sort((a, b) => (b.order ?? 0) - (a.order ?? 0));
    } catch (error) {
        console.warn(LOG, `Could not load lorebook ${name}`, error);
        return [];
    }
}

/** SillyTavern's global World Info matching settings. */
export function matchingDefaults() {
    return {
        wholeWords: !!worldInfo.world_info_match_whole_words,
        caseSensitive: !!worldInfo.world_info_case_sensitive,
        depth: Number(worldInfo.world_info_depth ?? 2) || 2,
    };
}

const escapeRegex = (t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function keyMatches(key, text, entry, defaults) {
    const k = String(key ?? '').trim();
    if (!k) return false;
    const rx = k.match(/^\/([\s\S]+)\/([a-z]*)$/);
    if (rx) {
        try { return new RegExp(rx[1], rx[2]).test(text); } catch { return false; }
    }
    const caseSensitive = entry.caseSensitive ?? defaults.caseSensitive;
    const wholeWords = entry.matchWholeWords ?? defaults.wholeWords;
    const hay = caseSensitive ? text : text.toLowerCase();
    const needle = caseSensitive ? k : k.toLowerCase();
    if (wholeWords && !/\s/.test(needle)) return new RegExp(`(?:^|\\W)${escapeRegex(needle)}(?:$|\\W)`).test(hay);
    return hay.includes(needle);
}

/** Whether an entry's keywords (and secondary keys) match the text. Constant entries count as matching. */
export function entryTriggers(entry, text, defaults = matchingDefaults()) {
    if (entry.constant) return true;
    const primary = (Array.isArray(entry.key) ? entry.key : []).some((k) => keyMatches(k, text, entry, defaults));
    if (!primary) return false;
    const secondary = Array.isArray(entry.keysecondary) ? entry.keysecondary.filter((k) => String(k).trim()) : [];
    if (!entry.selective || !secondary.length) return true;
    const hits = secondary.map((k) => keyMatches(k, text, entry, defaults));
    switch (Number(entry.selectiveLogic ?? 0)) {
        case 1: return !hits.every(Boolean); // NOT ALL
        case 2: return !hits.some(Boolean); // NOT ANY
        case 3: return hits.every(Boolean); // AND ALL
        default: return hits.some(Boolean); // AND ANY
    }
}

/** A scanner for "would trigger now": the last N chat messages (N = the entry's scan depth). */
export function chatScanner() {
    const c = ctx();
    const texts = hasOpenChat()
        ? c.chat.filter((m) => m && !m.is_system).map((m) => String(m.mes ?? ''))
        : [];
    const cache = new Map();
    const defaults = matchingDefaults();
    return (entry) => {
        if (!texts.length) return false;
        const depth = Math.max(0, Number(entry.scanDepth ?? defaults.depth) || 0);
        if (!depth) return false;
        if (!cache.has(depth)) cache.set(depth, texts.slice(-depth).join('\n'));
        return entryTriggers(entry, cache.get(depth), defaults);
    };
}

/**
 * Why an entry is in or out by default.
 * @returns {'constant'|'triggered'|'off'|'disabled'}
 */
export function defaultStatus(entry, { related, scan }) {
    if (entry.disable || !String(entry.content ?? '').trim()) return 'disabled';
    if (entry.constant) return 'constant';
    if (related && scan?.(entry)) return 'triggered';
    return 'off';
}

/** Whether an entry is selected: the user's change if any, else the default. */
export function isPicked(entry, picks, status) {
    const id = String(entry.uid);
    if (picks?.on?.includes(id)) return true;
    if (picks?.off?.includes(id)) return false;
    return status === 'constant' || status === 'triggered';
}

/** Records a change, keeping only differences from the default. */
function setPick(picks, entry, on, status) {
    const id = String(entry.uid);
    const byDefault = status === 'constant' || status === 'triggered';
    picks.on = picks.on.filter((x) => x !== id);
    picks.off = picks.off.filter((x) => x !== id);
    if (on && !byDefault) picks.on.push(id);
    if (!on && byDefault) picks.off.push(id);
}

/**
 * A lorebook's selected entries as context items, in trimming order: hand-ticked first (kept
 * longest), then constant, then triggered (trimmed first, from the end).
 */
export async function lorebookItems(name, { picks = null, related = false, scan = null } = {}) {
    const entries = await loadEntries(name);
    scan ??= related ? chatScanner() : null;
    const rank = { hand: 0, constant: 1, triggered: 2 };
    const chosen = [];
    for (const e of entries) {
        if (!String(e.content ?? '').trim()) continue;
        const status = defaultStatus(e, { related, scan });
        if (!isPicked(e, picks, status)) continue;
        const byHand = picks?.on?.includes(String(e.uid));
        chosen.push({ rank: byHand ? rank.hand : (rank[status] ?? rank.triggered), label: entryTitle(e), text: `### ${entryTitle(e)}\n${String(e.content).trim()}`, picked: !!byHand });
    }
    return chosen.sort((a, b) => a.rank - b.rank).map(({ rank: _r, ...item }) => item);
}

/* ---------------------------------------------------------------- sections -- */

/**
 * Context sections in trimming order (the first is trimmed first):
 * chat (oldest messages first), lorebooks (from the end), cards (never trimmed).
 * Hosts can insert their own sections in between.
 * @param {object} rawOpts Context options.
 * @param {{ related?: boolean, skipBooks?: string[] }} [o]
 * @returns {Promise<{ key: string, label: string, items: {label:string,text:string}[], trimFrom: 'start'|'end'|'none' }[]>}
 */
export async function contextSections(rawOpts, { related = false, skipBooks = [], chatSource = null, entityParts = [] } = {}) {
    const opts = normalizeContextOptions(rawOpts);
    const c = ctx();
    const sections = [];
    if (opts.chat && opts.chatMessages > 0) {
        // chatSource: messages from somewhere other than the open chat (see contextPanel).
        const source = chatSource ? (await chatSource.messages()).slice(-opts.chatMessages) : getCleanChatMessages(opts.chatMessages);
        const msgs = source.map((m) => ({ label: m.name, text: `${m.name}: ${stripMarkup(m.text)}` }));
        if (msgs.length) sections.push({ key: 'chat', label: 'Recent story so far (oldest first)', items: msgs, trimFrom: 'start' });
    }
    const used = new Set(skipBooks.filter(Boolean));
    const scan = related ? chatScanner() : null;
    const bookItems = [];
    for (const name of opts.books) {
        if (!name || used.has(name)) continue;
        used.add(name);
        bookItems.push(...await lorebookItems(name, { picks: opts.picks[name], related, scan }));
    }
    // Hand-ticked entries of every book stay to the last.
    bookItems.sort((a, b) => Number(b.picked) - Number(a.picked));
    if (bookItems.length) sections.push({ key: 'books', label: 'Lorebooks', items: bookItems, trimFrom: 'end' });
    const cardItems = [];
    for (const avatar of opts.chars) {
        const index = c.characters.findIndex((x) => x.avatar === avatar);
        if (index === -1) continue;
        try { await c.unshallowCharacter?.(String(index)); } catch { /* use what is loaded */ }
        cardItems.push({ label: c.characters[index].name, text: characterCard(c.characters[index]) });
    }
    for (const avatar of opts.personas) {
        const text = personaCard(avatar, { includeSpeech: opts.includeSpeech });
        if (text) cardItems.push({ label: avatar, text });
    }
    if (cardItems.length) sections.push({ key: 'cards', label: 'Characters and personas', items: cardItems, trimFrom: 'none' });
    // Per-person parts (e.g. RPG sheets), one section per part, never trimmed.
    for (const part of entityParts) {
        if (typeof part.text !== 'function') continue;
        const items = [];
        for (const key of opts.parts[part.key] ?? []) {
            const [kind, ...rest] = key.split(':');
            const value = rest.join(':');
            const text = String(await part.text(kind === 'char' ? 'character' : 'persona', value) ?? '').trim();
            if (text) items.push({ label: value, text });
        }
        if (items.length) sections.push({ key: `part:${part.key}`, label: part.sectionLabel ?? part.label, items, trimFrom: 'none' });
    }
    return sections;
}

/**
 * Trims sections to the budget (estimated tokens) in order, and renders them.
 * @returns {{ text: string, tokens: number, trimmed: Record<string, number>, overBudget: boolean }}
 */
export function renderContext(sections, budget) {
    const work = sections.map((s) => ({ ...s, items: [...s.items] }));
    const sizeOf = () => work.reduce((sum, s) => sum + estimateTokens(s.label) + s.items.reduce((a, i) => a + estimateTokens(i.text) + 1, 0), 0);
    const trimmed = {};
    let total = sizeOf();
    for (const s of work) {
        if (total <= budget) break;
        if (s.trimFrom === 'none') continue;
        while (s.items.length && total > budget) {
            const removed = s.trimFrom === 'start' ? s.items.shift() : s.items.pop();
            total -= estimateTokens(removed.text) + 1;
            trimmed[s.key] = (trimmed[s.key] || 0) + 1;
        }
    }
    const blocks = work.filter((s) => s.items.length).map((s) => `## ${s.label}\n${s.items.map((i) => i.text).join('\n\n')}`);
    const text = blocks.length ? `# BACKGROUND CONTEXT\n${blocks.join('\n\n')}` : '';
    return { text, tokens: total, trimmed, overBudget: total > budget };
}

/** A note on what was trimmed, for the user. */
export function describeTrimmed(trimmed, labels = {}) {
    const names = { chat: 'chat messages', books: 'lorebook entries', ...labels };
    const parts = Object.entries(trimmed || {}).filter(([, n]) => n > 0).map(([k, n]) => `${n} ${names[k] ?? k}`);
    return parts.length ? `Trimmed to fit the context window: ${parts.join(', ')}.` : '';
}

/* ---------------------------------------------------------------- pickers -- */

/**
 * A searchable checklist with thumbnails (characters and personas).
 * @param {{ items: {value:string,label:string,thumb:string,group:string}[], selected: (item)=>boolean, onToggle: (item, on:boolean)=>void, label: string }} p
 */
/**
 * A searchable list of characters and personas. With `parts`, each row has a "Card" box and one
 * box per part (e.g. an RPG sheet): [{ key, label, title?, available?(item) }], read with
 * partSelected(item, key) and changed with onPart(item, key, on).
 */
export function entityPicker({ items, selected, onToggle, label, parts = [], partSelected = () => false, onPart = () => {} }) {
    const wrap = el('div', { class: 'stf-picklist' });
    const search = el('input', { type: 'search', class: 'text_pole', placeholder: `Search ${label.toLowerCase()}…`, attrs: { 'aria-label': `Search ${label}` } });
    const list = el('div', { class: 'stf-extra-list stf-picklist-items', attrs: { role: 'group', 'aria-label': label } });
    const count = el('div', { class: 'stf-hint', attrs: { 'aria-live': 'polite' } });
    const updateCount = () => {
        const cards = items.filter(selected).length;
        count.textContent = parts.length
            ? [`${cards} card${cards === 1 ? '' : 's'}`, ...parts.map((p) => { const n = items.filter((i) => partSelected(i, p.key)).length; return `${n} ${p.label.toLowerCase()}${n === 1 ? '' : 's'}`; })].join(', ') + ' selected'
            : `${cards} selected`;
    };
    const render = () => {
        list.replaceChildren();
        const q = search.value.trim().toLowerCase();
        let lastGroup = null;
        const shown = items.filter((i) => !q || i.label.toLowerCase().includes(q));
        if (!shown.length) list.append(el('div', { class: 'stf-hint', text: 'Nothing found.' }));
        for (const item of shown) {
            if (item.group && item.group !== lastGroup) {
                lastGroup = item.group;
                list.append(el('div', { class: 'stf-subhead', text: item.group }));
            }
            if (!parts.length) {
                const box = checkbox(item.tag ? `${item.label} ${item.tag}` : item.label, selected(item), (v) => { onToggle(item, v); updateCount(); });
                if (item.thumb) box.wrap.prepend(el('img', { class: 'stf-thumb', src: item.thumb, alt: '', loading: 'lazy' }));
                list.append(box.wrap);
                continue;
            }
            // A row per person: picture, name, then "Card" and each part.
            const row = el('div', { class: 'stf-person' });
            if (item.thumb) row.append(el('img', { class: 'stf-thumb', src: item.thumb, alt: '', loading: 'lazy' }));
            row.append(el('span', { class: 'stf-person-name', title: item.tag ? `${item.label} ${item.tag}` : item.label }, [
                item.label,
                item.tag ? el('span', { class: 'stf-person-tag', text: ` ${item.tag}` }) : null,
            ]));
            const card = checkbox('Card', selected(item), (v) => { onToggle(item, v); updateCount(); }, { title: 'Send their card description' });
            card.input.setAttribute('aria-label', `${item.label}: card`);
            row.append(card.wrap);
            for (const p of parts) {
                const ok = p.available ? !!p.available(item) : true;
                const box = checkbox(p.label, ok && partSelected(item, p.key), (v) => { onPart(item, p.key, v); updateCount(); }, { title: ok ? (p.title ?? '') : `No ${p.label.toLowerCase()}` });
                box.input.disabled = !ok;
                box.input.setAttribute('aria-label', `${item.label}: ${p.label}`);
                // The owner's own parts are what's being made: no box (the space keeps the columns).
                if (item.noParts) { box.wrap.classList.add('stf-person-gap'); box.wrap.setAttribute('aria-hidden', 'true'); box.input.disabled = true; box.input.tabIndex = -1; }
                row.append(box.wrap);
            }
            list.append(row);
        }
    };
    search.addEventListener('input', render);
    render();
    updateCount();
    wrap.append(search, count, list);
    return wrap;
}

const STATUS_TEXT = {
    constant: 'Constant',
    triggered: 'Would trigger now',
    off: 'Not active',
    disabled: 'Disabled',
};

/**
 * The pop-up for choosing a lorebook's entries. Changes `picks` in place.
 * @returns {Promise<boolean>} Whether Done was pressed.
 */
export async function entryPicker(ext, name, picks, { related = false } = {}) {
    const entries = (await loadEntries(name)).filter((e) => String(e.content ?? '').trim());
    const scan = related ? chatScanner() : null;
    const work = { on: [...picks.on], off: [...picks.off] };
    const statusOf = new Map(entries.map((e) => [e, defaultStatus(e, { related, scan })]));
    const count = el('div', { class: 'stf-hint', attrs: { 'aria-live': 'polite' } });
    const search = el('input', { type: 'search', class: 'text_pole', placeholder: 'Search entries…', attrs: { 'aria-label': 'Search entries' } });
    const list = el('div', { class: 'stf-entry-list', attrs: { role: 'group', 'aria-label': `Entries of ${name}` } });
    const updateCount = () => {
        const n = entries.filter((e) => isPicked(e, work, statusOf.get(e))).length;
        count.textContent = `${n} of ${entries.length} entries selected.`;
    };
    const render = () => {
        list.replaceChildren();
        const q = search.value.trim().toLowerCase();
        const shown = entries.filter((e) => !q || entryTitle(e).toLowerCase().includes(q) || String(e.content).toLowerCase().includes(q));
        if (!shown.length) list.append(el('div', { class: 'stf-hint', text: entries.length ? 'Nothing found.' : 'This lorebook has no entries with text.' }));
        for (const e of shown) {
            const status = statusOf.get(e);
            const box = checkbox(entryTitle(e), isPicked(e, work, status), (v) => { setPick(work, e, v, status); updateCount(); });
            box.wrap.classList.add('stf-entry');
            box.wrap.append(el('span', { class: ['stf-badge', `stf-badge--${status}`], text: STATUS_TEXT[status] }));
            const snippet = String(e.content).replace(/\s+/g, ' ').trim();
            box.wrap.append(el('small', { class: 'stf-hint stf-entry-snippet', text: snippet.length > 160 ? `${snippet.slice(0, 160)}…` : snippet }));
            list.append(box.wrap);
        }
    };
    const setAll = (on) => {
        for (const e of entries) setPick(work, e, on, statusOf.get(e));
        render();
        updateCount();
    };
    search.addEventListener('input', render);
    const explain = related
        ? 'Selected by default: constant entries, and entries whose keywords appear in the recent chat (within each entry\'s scan depth). Any entry can be ticked.'
        : 'Selected by default: constant entries. Any entry can be ticked.';
    const content = el('div', { class: 'stf-entry-picker' }, [
        el('p', { class: 'stf-hint', text: explain }),
        el('div', { class: 'stf-button-bar' }, [
            button('Select all', { icon: 'fa-square-check', onClick: () => setAll(true) }),
            button('Deselect all', { icon: 'fa-square', onClick: () => setAll(false) }),
            button('Back to defaults', { icon: 'fa-rotate-left', onClick: () => { work.on = []; work.off = []; render(); updateCount(); } }),
        ]),
        search,
        count,
        list,
    ]);
    render();
    updateCount();
    const choice = await form(ext, `Entries: ${name}`, content, [
        { id: 'done', label: 'Done', icon: 'fa-check', kind: 'primary' },
        { id: 'cancel', label: 'Cancel', icon: 'fa-xmark' },
    ], { kind: 'lore-entries', player: false });
    if (choice !== 'done') return false;
    picks.on = work.on;
    picks.off = work.off;
    return true;
}

/** A dropdown for the connection used: framework default, or this extension's own. */
export function connectionSelect(ext, onChange) {
    const profiles = getChatCompletionProfiles();
    const current = usesDefault(ext, 'profileId') ? '__default' : setting(ext, 'profileId');
    const options = [
        { value: '__default', label: 'Framework default' },
        { value: '', label: 'Current connection' },
        ...profiles.map((p) => ({ value: p.id, label: `Profile: ${p.name}` })),
    ];
    if (current && current !== '__default' && !profiles.some((p) => p.id === current)) options.push({ value: current, label: 'Missing profile (choose another)' });
    const sel = select(options, current, (v) => {
        setSetting(ext, 'profileId', v === '__default' ? undefined : v);
        onChange?.();
    });
    return field('Generate with', sel, { hint: 'Profiles come from the Connection Manager extension (Chat Completion only).' }).wrap;
}

/**
 * A lorebook chip. With onEdit, the whole chip opens the lorebook's entries (click, Enter or
 * Space); the × only removes it.
 * @param {{ label: string, note?: string, onEdit?: () => void, onRemove?: () => void }} p
 */
export function bookChip({ label, note = '', onEdit = null, onRemove = null }) {
    const chip = el('span', { class: ['stf-chip', onEdit ? 'stf-chip--editable' : ''], attrs: { role: 'listitem' } }, [
        el('span', { class: 'stf-chip-name', text: label }),
        note ? el('small', { class: 'stf-chip-note', text: note }) : null,
    ]);
    if (onEdit) {
        chip.tabIndex = 0;
        chip.title = `Choose the entries of ${label}`;
        chip.setAttribute('aria-label', `${label}${note}: choose entries`);
        chip.addEventListener('click', () => onEdit());
        chip.addEventListener('keydown', (event) => {
            if (event.target !== chip || (event.key !== 'Enter' && event.key !== ' ')) return;
            event.preventDefault();
            onEdit();
        });
    }
    if (onRemove) {
        chip.append(el('button', {
            type: 'button', class: 'stf-chip-remove', title: `Remove ${label}`, attrs: { 'aria-label': `Remove ${label}` },
            on: { click: (event) => { event.stopPropagation(); onRemove(); } },
        }, [el('i', { class: 'fa-solid fa-xmark', attrs: { 'aria-hidden': 'true' } })]));
    }
    return chip;
}

/**
 * The "Context sent to the AI" panel.
 * @param {object} p
 * @param {string} p.ext
 * @param {object} p.options Context options (changed in place).
 * @param {() => void} [p.onChange] After any change (save here).
 * @param {() => Promise<{ tokens: number, budget: number, note?: string }>} p.estimate
 * @param {boolean} [p.related=false] The feature is about the current chat (lorebook defaults).
 * @param {boolean} [p.open=false]
 * @param {string[]} [p.hideBooks] Lorebooks not offered.
 * @param {{ label: string, key: string, list: () => {id:string, name:string}[] }} [p.extraBooks]
 *   Extra things listed with the lorebooks (e.g. unfinished drafts), stored in options[key].
 * @param {{ key: string, label: string, hint?: string, default?: boolean }[]} [p.toggles] Extra checkboxes.
 * @param {boolean} [p.speechToggle=false] "Include speech examples".
 * @param {boolean} [p.connection=true] The connection dropdown.
 * @returns {{ element: HTMLElement, refresh: () => void, refreshEstimate: () => void }}
 */
/**
 * chatSource replaces the "Current chat" row with other messages, e.g. a story that isn't open:
 * { label, messages: async () => [{ name, text }] (oldest first, hidden and system ones left out) }.
 * Pass the same chatSource to contextSections.
 */
/**
 * Per person (decision D31 extension point): `entityParts` adds boxes next to each person's
 * "Card", e.g. RPG Kit's sheet: [{ key, label, title?, available?(kind, value), text?(kind, value) }].
 * Choices are kept in options.parts[key] as 'char:<avatar>' / 'persona:<avatar>'. `hideEntities`
 * leaves people out of the list (same keys); `inScene(kind, value)` puts them first, under
 * "In this chat". Pass the same entityParts to contextSections to send the parts' text.
 * `owner: { kind: 'character'|'persona', value }` is the person the feature works on: listed
 * first, marked "(this character)" / "(this persona)", without part boxes. The current persona
 * always comes first among the personas, marked "(current persona)" (unless it's the owner).
 */
export function contextPanel({ ext, options, onChange, estimate, related = false, open = false, hideBooks = [], extraBooks = null, toggles = [], speechToggle = false, connection = true, chatSource = null, entityParts = [], hideEntities = [], inScene = null, owner = null }) {
    Object.assign(options, normalizeContextOptions(options));
    if (extraBooks && !Array.isArray(options[extraBooks.key])) options[extraBooks.key] = [];
    const { details, body } = section('Context sent to the AI', null, { open, className: 'stf-context' });
    const status = el('div', { class: 'stf-context-status', attrs: { 'aria-live': 'polite' } });
    const announcer = liveRegion();

    const refreshEstimate = debounce(async () => {
        status.textContent = 'Estimating context size…';
        try {
            const { tokens, budget, note } = await estimate();
            status.textContent = `Context ≈ ${formatNumber(tokens)} tokens of ${formatNumber(budget)} available.${note ? ' ' + note : ''}`;
            status.classList.toggle('stf-warning', !!note);
        } catch (error) {
            status.textContent = `Could not estimate context: ${errorMessage(error)}`;
        }
    }, 500);

    const changed = () => {
        onChange?.();
        refreshEstimate();
    };

    const editEntries = async (name) => {
        options.picks[name] ??= { on: [], off: [] };
        if (await entryPicker(ext, name, options.picks[name], { related })) {
            if (!options.picks[name].on.length && !options.picks[name].off.length) delete options.picks[name];
            renderBooks();
            changed();
        }
    };

    /* ----- lorebooks: dropdown + chips (each opens its entry list) ----- */
    const booksHost = el('div', { class: 'stf-books' });
    const renderBooks = () => {
        booksHost.replaceChildren();
        const all = lorebookNames().filter((n) => !hideBooks.includes(n));
        const extras = extraBooks?.list() ?? [];
        const picker = el('select', { class: 'text_pole', attrs: { 'aria-label': 'Add a lorebook' } });
        picker.append(el('option', { value: '', text: 'Add a lorebook…' }));
        for (const name of all.filter((n) => !options.books.includes(n))) picker.append(el('option', { value: `book:${name}`, text: name }));
        const freeExtras = extras.filter((d) => !options[extraBooks.key].includes(d.id));
        if (freeExtras.length) {
            const group = el('optgroup', { label: extraBooks.label });
            for (const d of freeExtras) group.append(el('option', { value: `extra:${d.id}`, text: d.name }));
            picker.append(group);
        }
        picker.addEventListener('change', () => {
            const v = picker.value;
            if (v.startsWith('book:')) {
                const name = v.slice(5);
                options.books = [...new Set([...options.books, name])];
                renderBooks();
                booksHost.querySelector('select')?.focus();
                changed();
                return;
            }
            if (v.startsWith('extra:')) options[extraBooks.key] = [...new Set([...options[extraBooks.key], v.slice(6)])];
            renderBooks();
            booksHost.querySelector('select')?.focus();
            changed();
        });
        const chips = el('div', { class: 'stf-chips', attrs: { role: 'list', 'aria-label': 'Lorebooks included' } });
        const chip = (label, onRemove, onEdit = null, note = '') => bookChip({
            label, note, onEdit,
            onRemove: () => { onRemove(); renderBooks(); changed(); booksHost.querySelector('select')?.focus(); },
        });
        for (const name of options.books) {
            const p = options.picks[name];
            const note = p && (p.on.length || p.off.length) ? ` (${p.on.length ? `+${p.on.length}` : ''}${p.on.length && p.off.length ? ' ' : ''}${p.off.length ? `−${p.off.length}` : ''})` : '';
            chips.append(chip(name, () => { options.books = options.books.filter((b) => b !== name); delete options.picks[name]; }, () => void editEntries(name), note.trim()));
        }
        for (const id of options[extraBooks?.key] ?? []) {
            const d = extras.find((x) => x.id === id);
            if (d) chips.append(chip(d.name, () => { options[extraBooks.key] = options[extraBooks.key].filter((x) => x !== id); }));
        }
        if (!chips.children.length) chips.append(el('span', { class: 'stf-hint', text: 'No lorebooks included.' }));
        booksHost.append(field('Lorebooks', picker, { hint: 'Click a lorebook to choose its entries.' }).wrap, chips);
    };

    const addBound = async (target) => {
        const books = await boundLorebooks(target);
        const added = books.filter((b) => !options.books.includes(b) && !hideBooks.includes(b));
        if (!added.length) return;
        options.books = [...options.books, ...added];
        renderBooks();
        announcer.textContent = `Added bound lorebook${added.length > 1 ? 's' : ''}: ${added.join(', ')}.`;
        changed();
    };

    const render = () => {
        body.replaceChildren();
        const c = ctx();
        renderBooks();
        body.append(booksHost);

        const personas = pu().personas || {};
        const hidden = new Set(hideEntities);
        const scene = (kind, value) => !!inScene?.(kind === 'char' ? 'character' : 'persona', value);
        const groupOf = (kind, value, plain) => (scene(kind, value) ? 'In this chat' : plain);
        const rank = { 'In this chat': 0, Characters: 1, Personas: 2 };
        const ownerKind = owner ? (owner.kind === 'character' || owner.kind === 'char' ? 'char' : 'persona') : null;
        const isOwner = (kind, value) => !!owner && kind === ownerKind && value === owner.value;
        const mine = currentPersona();
        // One mark at most: the owner's beats "(current persona)".
        const tagOf = (kind, value) => (isOwner(kind, value) ? (kind === 'char' ? '(this character)' : '(this persona)')
            : kind === 'persona' && value === mine ? '(current persona)' : null);
        const first = (i) => (isOwner(i.kind, i.value) ? 0 : i.kind === 'persona' && i.value === mine ? 1 : 2);
        const items = [
            ...c.characters.map((ch) => ({ value: ch.avatar, label: ch.name, thumb: c.getThumbnailUrl('avatar', ch.avatar), group: groupOf('char', ch.avatar, 'Characters'), kind: 'char' })),
            ...Object.entries(personas).map(([avatar, name]) => ({ value: avatar, label: name, thumb: c.getThumbnailUrl('persona', avatar), group: groupOf('persona', avatar, 'Personas'), kind: 'persona' })),
        ].filter((i) => !hidden.has(`${i.kind}:${i.value}`))
            .map((i) => {
                const tag = tagOf(i.kind, i.value);
                // The owner heads the whole list, in the first group.
                return isOwner(i.kind, i.value) ? { ...i, tag, noParts: true, group: inScene ? 'In this chat' : null } : { ...i, tag };
            })
            .sort((a, b) => (first(a) === 0 ? -1 : first(b) === 0 ? 1 : 0)
                || rank[a.group] - rank[b.group] || first(a) - first(b) || a.label.localeCompare(b.label));
        const partKey = (item) => `${item.kind}:${item.value}`;
        const picker = entityPicker({
            label: 'Characters and personas',
            items,
            parts: entityParts.map((p) => ({ ...p, available: p.available ? (item) => p.available(item.kind === 'char' ? 'character' : 'persona', item.value) : null })),
            partSelected: (item, key) => (options.parts[key] ?? []).includes(partKey(item)),
            onPart: (item, key, on) => {
                const list = options.parts[key] ?? [];
                options.parts[key] = on ? [...new Set([...list, partKey(item)])] : list.filter((x) => x !== partKey(item));
                changed();
            },
            selected: (item) => (item.kind === 'char' ? options.chars : options.personas).includes(item.value),
            onToggle: (item, on) => {
                const key = item.kind === 'char' ? 'chars' : 'personas';
                options[key] = on ? [...new Set([...options[key], item.value])] : options[key].filter((x) => x !== item.value);
                changed();
                if (on) void addBound(item.kind === 'char' ? { character: item.value } : { persona: item.value });
            },
        });
        body.append(section('Characters and personas', [
            el('p', { class: 'stf-hint', text: entityParts.length
                ? `Card: their description.${entityParts.map((p) => ` ${p.label}: ${p.title ?? 'sent as well'}.`).join('')} Lorebooks bound to someone are added above when you tick their card.`
                : 'Their cards are sent as context. Lorebooks bound to them are added to the list above; remove any you don\'t want.' }),
            picker,
        ], { open: options.chars.length + options.personas.length + Object.values(options.parts).reduce((n, l) => n + l.length, 0) > 0, className: 'stf-subsection' }).details);

        const chatOpen = chatSource ? true : hasOpenChat();
        const chatBox = checkbox(chatSource?.label ?? 'Current chat', options.chat && chatOpen, (v) => { options.chat = v; slider.disabled = !v; changed(); updateChatInfo(); });
        chatBox.input.disabled = !chatOpen;
        const slider = el('input', { type: 'range', min: 1, max: Math.max(200, options.chatMessages || 0), step: 1, value: String(Math.max(1, options.chatMessages || 20)), disabled: !options.chat || !chatOpen, class: 'stf-range' });
        const chatInfo = el('span', { class: 'stf-hint', attrs: { 'aria-live': 'polite' } });
        const updateChatInfo = debounce(async () => {
            if (!chatOpen) { chatInfo.textContent = 'No chat is open.'; return; }
            let all;
            try {
                all = chatSource ? await chatSource.messages() : getCleanChatMessages(Infinity);
            } catch (error) {
                chatInfo.textContent = `Could not read the messages: ${errorMessage(error)}`;
                return;
            }
            // The slider reaches every message there is; the budget decides what fits.
            slider.max = String(Math.max(1, all.length));
            const n = Math.min(Number(slider.value), all.length);
            const msgs = all.slice(-Math.max(1, n));
            const tokens = await countTokens(msgs.map((m) => `${m.name}: ${m.text}`).join('\n'));
            chatInfo.textContent = n >= all.length
                ? `All ${all.length} messages (hidden and system messages left out) ≈ ${formatNumber(tokens)} tokens`
                : `Last ${n} of ${all.length} messages (hidden and system messages left out) ≈ ${formatNumber(tokens)} tokens`;
        }, 250);
        slider.addEventListener('input', () => { options.chatMessages = Number(slider.value); updateChatInfo(); });
        slider.addEventListener('change', changed);
        slider.setAttribute('aria-label', 'Number of recent chat messages to include');
        body.append(el('div', { class: 'stf-chat-row' }, [chatBox.wrap, slider, chatInfo]));
        updateChatInfo();

        for (const t of toggles) {
            if (options[t.key] === undefined) options[t.key] = t.default ?? false;
            body.append(checkbox(t.label, !!options[t.key], (v) => { options[t.key] = v; changed(); }, { hint: t.hint ?? null }).wrap);
        }
        if (speechToggle) {
            body.append(checkbox('Include speech examples', options.includeSpeech, (v) => { options.includeSpeech = v; changed(); }, {
                hint: 'Off by default: example dialogue tends to pull the AI into its format.',
            }).wrap);
        }
        if (connection) body.append(connectionSelect(ext, changed));
        body.append(announcer);
        refreshEstimate();
    };

    details.addEventListener('toggle', () => { if (details.open) render(); });
    if (open) render();
    else refreshEstimate();
    const element = el('div', { class: 'stf-context-wrap' }, [details, status]);
    return { element, refresh: () => (details.open ? render() : refreshEstimate()), refreshEstimate };
}
