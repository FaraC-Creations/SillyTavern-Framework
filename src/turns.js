/**
 * Who handles a character's turn, when two extensions could.
 *
 * Responders: an extension that replaces a character's ordinary replies (the Toolbox's Tool
 * Response) registers a test. Extensions that would otherwise act on that character's turns by
 * themselves (RPG Kit's automatic picks) ask `responderFor(avatar)` first and stand aside.
 *
 * Claims: an extension that starts a character's reply itself, at the user's request (RPG Kit's
 * Pick for me and actions), claims that character's turn while it runs. Responders ask
 * `claimedBy(avatar)` and stand aside for that reply.
 */

const responders = new Map(); // ext → (avatar) => boolean
const claims = new Map(); // avatar → [{ ext }]

/**
 * Registers an extension that answers some characters' turns itself.
 * @param {string} ext
 * @param {(avatar: string) => boolean} test True when this extension answers the character's turns.
 * @returns {() => void} Removes it.
 */
export function setResponder(ext, test) {
    responders.set(ext, test);
    return () => { if (responders.get(ext) === test) responders.delete(ext); };
}

/** The extension that answers this character's turns, or null. */
export function responderFor(avatar, { except = null } = {}) {
    if (!avatar) return null;
    for (const [ext, test] of responders) {
        if (ext === except) continue;
        try {
            if (test(avatar)) return ext;
        } catch (error) {
            console.warn('[Extension Framework]', `Turn responder of ${ext} failed`, error);
        }
    }
    return null;
}

/**
 * Claims a character's turn while the claiming extension runs it. Claims nest.
 * @returns {() => void} Releases the claim (call it in a finally).
 */
export function claimTurn(avatar, ext) {
    if (!avatar) return () => {};
    const entry = { ext };
    const list = claims.get(avatar) ?? [];
    list.push(entry);
    claims.set(avatar, list);
    let released = false;
    return () => {
        if (released) return;
        released = true;
        const now = claims.get(avatar) ?? [];
        const i = now.indexOf(entry);
        if (i !== -1) now.splice(i, 1);
        if (!now.length) claims.delete(avatar);
    };
}

/** The extension running this character's turn now, or null. */
export function claimedBy(avatar) {
    const list = avatar ? claims.get(avatar) : null;
    return list?.length ? list[list.length - 1].ext : null;
}
