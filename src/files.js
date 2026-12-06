/**
 * JSON export and import (decision D48). Files carry { kind, version, data }, so a file from one
 * extension is refused clearly by another.
 */
import { el } from './dom.js';
import { readFileAsText } from './util.js';

/** Downloads data as a JSON file with a kind and version header. */
export function downloadJson(fileName, { kind, version = 1, data }) {
    const text = JSON.stringify({ kind, version, exported: new Date().toISOString(), data }, null, 2);
    downloadText(fileName.endsWith('.json') ? fileName : `${fileName}.json`, text);
}

/** Downloads any text. */
export function downloadText(fileName, text, mime = 'application/json') {
    const url = URL.createObjectURL(new Blob([text], { type: mime }));
    const a = el('a', { href: url, download: fileName });
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
}

/**
 * Reads a JSON file exported with downloadJson.
 * @param {File} file
 * @param {{ kind: string|string[] }} o
 * @returns {Promise<{ kind: string, version: number, data: any }>} Throws a readable error otherwise.
 */
export async function readJsonFile(file, { kind }) {
    let obj;
    try {
        obj = JSON.parse(await readFileAsText(file));
    } catch {
        throw new Error(`${file.name} isn't a JSON file.`);
    }
    const kinds = Array.isArray(kind) ? kind : [kind];
    if (obj && typeof obj === 'object' && typeof obj.kind === 'string' && 'data' in obj) {
        if (!kinds.includes(obj.kind)) throw new Error(`${file.name} is a "${obj.kind}" file, not ${kinds.map((k) => `"${k}"`).join(' or ')}.`);
        return { kind: obj.kind, version: Number(obj.version) || 1, data: obj.data };
    }
    throw new Error(`${file.name} isn't a ${kinds.join(' or ')} file.`);
}

/** Asks the user for a JSON file, then reads it as readJsonFile does. Resolves to null if cancelled. */
export function pickJsonFile(o) {
    return new Promise((resolve, reject) => {
        const input = el('input', { type: 'file', accept: '.json,application/json', hidden: true });
        input.addEventListener('change', async () => {
            const file = input.files?.[0];
            input.remove();
            if (!file) { resolve(null); return; }
            try { resolve(await readJsonFile(file, o)); } catch (error) { reject(error); }
        });
        input.addEventListener('cancel', () => { input.remove(); resolve(null); });
        document.body.append(input);
        input.click();
    });
}
