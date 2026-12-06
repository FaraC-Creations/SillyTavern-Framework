/**
 * Reading model output (decision D36). Each extension keeps its own schemas.
 */
export { stripReasoning } from './send.js';

/** Removes a surrounding ``` fence. */
export function stripFences(text) {
    return String(text ?? '')
        .replace(/^\s*```[a-z]*\s*\n/i, '')
        .replace(/\n```\s*$/i, '')
        .trim();
}

function cleanTitle(title) {
    return String(title ?? '')
        .replace(/^#+\s*/, '')
        .replace(/^\*\*(.*)\*\*$/, '$1')
        .replace(/^["'“”]+|["'“”]+$/g, '')
        .replace(/^(title|name)\s*:\s*/i, '')
        .trim();
}

/**
 * Tagged output: <title>, <keywords>, <content>. Tolerant of missing or unclosed tags, so it
 * also works on text that is still streaming.
 * @returns {{ title: string, keywords: string[], content: string }}
 */
export function parseTagged(raw, { expectTitle = true } = {}) {
    const text = stripFences(raw);
    const titleMatch = text.match(/<title>([\s\S]*?)<\/title>/i);
    const keywordsMatch = text.match(/<keywords>([\s\S]*?)<\/keywords>/i);
    const contentMatch = text.match(/<content>([\s\S]*?)(?:<\/content>|$)/i);
    let title = titleMatch ? cleanTitle(titleMatch[1]) : '';
    const keywords = keywordsMatch ? keywordsMatch[1].split(/[,\n]/).map((x) => x.trim()).filter(Boolean) : [];
    let content;
    if (contentMatch) {
        content = contentMatch[1];
    } else {
        content = text
            .replace(/<title>[\s\S]*?<\/title>/gi, '')
            .replace(/<keywords>[\s\S]*?<\/keywords>/gi, '')
            .replace(/<\/?(title|keywords|content)>/gi, '')
            .replace(/<\/?[a-z]*$/i, ''); // an unfinished tag while streaming
        if (expectTitle && !title) {
            const lines = content.trim().split('\n');
            const first = lines[0] ?? '';
            if (first.length && first.length <= 80 && lines.length > 1) {
                title = cleanTitle(first);
                content = lines.slice(1).join('\n');
            }
        }
    }
    return { title, keywords, content: content.replace(/<\/?content>/gi, '').trim() };
}

/** Plain output: drops any stray tags. */
export function parsePlain(raw) {
    const t = stripFences(raw);
    const m = t.match(/<content>([\s\S]*?)(?:<\/content>|$)/i);
    return { title: '', keywords: [], content: (m ? m[1] : t).replace(/<\/?(title|keywords|content)>/gi, '').trim() };
}

/**
 * JSON from a model: fences, text around it, trailing commas and smart quotes are tolerated.
 * @returns {any} The value, or null if there is no JSON to read.
 */
export function parseJsonLoose(raw) {
    const text = stripFences(String(raw ?? '')).replace(/[“”]/g, '"').replace(/[‘’]/g, "'");
    const start = text.search(/[[{]/);
    if (start === -1) return null;
    const open = text[start];
    const close = open === '{' ? '}' : ']';
    const end = text.lastIndexOf(close);
    if (end <= start) return null;
    const body = text.slice(start, end + 1);
    for (const candidate of [body, body.replace(/,\s*([}\]])/g, '$1')]) {
        try { return JSON.parse(candidate); } catch { /* try the next */ }
    }
    return null;
}

/** Removes a "## Speech Examples" section (up to the next heading) from a description. */
export function stripSpeechSection(text) {
    return String(text ?? '')
        .replace(/(^|\n)#{1,3}\s*Speech Examples\s*\n[\s\S]*?(?=\n#{1,3}\s|\s*$)/i, '$1')
        .replace(/\n{3,}/g, '\n\n')
        .trim();
}
