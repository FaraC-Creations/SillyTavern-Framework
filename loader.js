/**
 * Extension Framework loader (decision D4).
 *
 * Copy this file, unchanged, into the root folder of your extension (next to its manifest.json).
 * It is the only framework code that is copied, because it runs before the framework is found.
 *
 *   import { loadFramework } from './loader.js';
 *   const fw = await loadFramework({ major: 2 });   // throws a readable Error if it can't be used
 *
 * The framework is found if it is already loaded, in the usual folder next to your extension
 * (SillyTavern-Framework), or when it announces itself shortly after (extensions load in parallel).
 */

const FOLDER = 'SillyTavern-Framework';
const READY_EVENT = 'stframework:ready';
const WAIT_MS = 5000;

const majorOf = (v) => Number(String(v ?? '0').split('.')[0]) || 0;

/** Why the framework can't be used, as a sentence for the user; '' if it can. */
export function frameworkProblem(major = 2) {
    const fw = globalThis.STFramework ?? null;
    if (!fw) return `This extension needs the Extension Framework (the ${FOLDER} extension). Install it, then reload SillyTavern.`;
    if (majorOf(fw.VERSION) < major) return `Extension Framework ${fw.VERSION} is installed, but this extension needs version ${major}.0 or newer. Update the ${FOLDER} extension, then reload.`;
    if (majorOf(fw.VERSION) > major) return `Extension Framework ${fw.VERSION} is newer than this extension supports (${major}.x). Update this extension.`;
    return '';
}

/**
 * @param {{ major?: number }} [o] The framework major version this extension is written for.
 * @returns {Promise<object>} The framework. Throws an Error whose message explains the problem.
 */
export async function loadFramework({ major = 2 } = {}) {
    if (!globalThis.STFramework) {
        try {
            await import(new URL(`../${FOLDER}/index.js`, import.meta.url).href);
        } catch { /* not in the usual folder; it may still announce itself */ }
    }
    if (!globalThis.STFramework) {
        await new Promise((resolve) => {
            const done = () => { clearTimeout(timer); resolve(); };
            const timer = setTimeout(() => { document.removeEventListener(READY_EVENT, done); resolve(); }, WAIT_MS);
            document.addEventListener(READY_EVENT, done, { once: true });
        });
    }
    const problem = frameworkProblem(major);
    if (problem) throw new Error(problem);
    return globalThis.STFramework;
}
