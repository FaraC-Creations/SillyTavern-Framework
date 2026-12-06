/**
 * Character cards and lorebooks (decision D46).
 *
 * Cards are changed through /api/characters/merge-attributes (the route SillyTavern's bulk
 * editor uses), so a character doesn't need to be selected, and only the given fields change.
 */
import { ctx, worldInfo } from '../st.js';

/* ------------------------------------------------------------------ cards -- */

export const characterIndex = (avatar) => (ctx().characters ?? []).findIndex((ch) => ch?.avatar === avatar);

/** A character from SillyTavern's list, fully loaded. */
export async function getCharacter(avatar) {
    const c = ctx();
    const i = characterIndex(avatar);
    if (i === -1) return null;
    try { await c.unshallowCharacter?.(String(i)); } catch { /* shallow data is enough */ }
    return c.characters[i];
}

/** The card as stored on the server (not SillyTavern's in-memory copy). */
export async function readCard(avatar) {
    const response = await fetch('/api/characters/get', {
        method: 'POST',
        headers: ctx().getRequestHeaders(),
        body: JSON.stringify({ avatar_url: avatar }),
    });
    if (!response.ok) throw new Error(`Reading the card failed (${response.status}).`);
    return await response.json();
}

/**
 * Changes only the given card fields, then refreshes SillyTavern's copy.
 * @param {string} avatar
 * @param {object} update Top-level fields and/or { data: { …, extensions: { … } } }.
 */
export async function mergeCard(avatar, update) {
    const c = ctx();
    const response = await fetch('/api/characters/merge-attributes', {
        method: 'POST',
        headers: c.getRequestHeaders(),
        body: JSON.stringify({ ...update, avatar }),
    });
    if (!response.ok) {
        let detail = '';
        try { detail = (await response.json())?.message ?? ''; } catch { /* no body */ }
        throw new Error(detail || `Saving the card failed (${response.status}).`);
    }
    try { await c.getOneCharacter?.(avatar); } catch { /* refreshed on the next load */ }
}

/** Writes one value under data.extensions[key] of a card. */
export async function writeExtensionField(avatar, key, value) {
    const c = ctx();
    const i = characterIndex(avatar);
    if (i !== -1 && typeof c.writeExtensionField === 'function') {
        await c.writeExtensionField(i, key, value);
        return;
    }
    await mergeCard(avatar, { data: { extensions: { [key]: value } } });
}

/* -------------------------------------------------------------- lorebooks -- */

export function lorebookNames() {
    return [...(worldInfo.world_names || [])].sort((a, b) => a.localeCompare(b));
}

export async function loadLorebook(name) {
    const data = await worldInfo.loadWorldInfo(name);
    if (!data || typeof data !== 'object') throw new Error(`Could not open the lorebook "${name}".`);
    data.entries ??= {};
    return data;
}

export async function saveLorebook(name, data) {
    await worldInfo.saveWorldInfo(name, data, true);
    try { ctx().reloadWorldInfoEditor?.(name); } catch { /* the editor shows another lorebook */ }
}

/**
 * Adds an entry to a lorebook.
 * @returns {Promise<number>} The new entry's uid.
 */
export async function addLoreEntry(name, { title, content, keywords = [], constant = false, order = 100 }) {
    if (!lorebookNames().includes(name)) throw new Error(`The lorebook "${name}" no longer exists.`);
    const data = await loadLorebook(name);
    const existing = Object.values(data.entries);
    const uid = existing.reduce((max, e) => Math.max(max, Number(e.uid) || 0), -1) + 1;
    const displayIndex = existing.reduce((max, e) => Math.max(max, Number(e.displayIndex) || 0), -1) + 1;
    const template = worldInfo.newWorldInfoEntryTemplate ? structuredClone(worldInfo.newWorldInfoEntryTemplate) : {};
    data.entries[uid] = {
        ...template,
        uid,
        key: constant ? [] : [...keywords],
        keysecondary: [],
        comment: title,
        content,
        constant: !!constant,
        selective: true,
        addMemo: true,
        disable: false,
        order,
        position: worldInfo.world_info_position?.before ?? 0,
        displayIndex,
    };
    await saveLorebook(name, data);
    return uid;
}

/** Changes fields of an entry. */
export async function updateLoreEntry(name, uid, patch) {
    const data = await loadLorebook(name);
    const entry = data.entries[uid];
    if (!entry) throw new Error(`Entry ${uid} isn't in the lorebook "${name}".`);
    Object.assign(entry, patch);
    await saveLorebook(name, data);
}
