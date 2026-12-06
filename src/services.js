/**
 * Services: one extension offers a feature to the others without either importing the other's
 * files. The provider calls provide(name, api); users call service(name) (null when no extension
 * offers it, e.g. it isn't installed) and can grey out what needs it.
 *
 * Known services:
 * - 'lorebookCovers' (UI Additions): get(book), set(book, url|null), upload(), chooseExisting(),
 *   generate({ title, workKey, heading, books, messages, messagesLabel }). See docs/API.md.
 */

const services = new Map(); // name → { ext, api }
const listeners = new Map(); // name → Set<fn>

/**
 * Offers a service. A later provide of the same name replaces it.
 * @param {string} name
 * @param {object} api
 * @param {{ ext?: string }} [o] Who provides it.
 * @returns {() => void} Withdraws it.
 */
export function provide(name, api, { ext = '' } = {}) {
    const entry = { ext, api: Object.freeze({ ...api }) };
    services.set(name, entry);
    for (const fn of [...(listeners.get(name) ?? [])]) {
        try { fn(entry.api); } catch (error) { console.warn('[Extension Framework]', `Service listener for ${name} failed`, error); }
    }
    return () => { if (services.get(name) === entry) services.delete(name); };
}

/** The service's API, or null when no extension offers it. */
export function service(name) {
    return services.get(name)?.api ?? null;
}

/** Calls fn(api) when the service is offered (at once if it already is). @returns {() => void} Stops listening. */
export function onService(name, fn) {
    if (!listeners.has(name)) listeners.set(name, new Set());
    listeners.get(name).add(fn);
    const now = service(name);
    if (now) fn(now);
    return () => listeners.get(name)?.delete(fn);
}
