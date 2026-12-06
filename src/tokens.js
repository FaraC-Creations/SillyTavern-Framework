/**
 * Token counting and the context budget (decision D32).
 * SillyTavern's tokenizer when available, otherwise about 3.5 characters a token.
 */
import { ctx } from '../st.js';
import { getMaxContext, getUserResponseLength, reasoningRoom } from './send.js';

/** A fast estimate, for budgeting while trimming. */
export function estimateTokens(text) {
    return Math.ceil(String(text ?? '').length / 3.5);
}

/** The real count where SillyTavern can give it (shown to the user). */
export async function countTokens(text) {
    const t = String(text ?? '');
    if (!t) return 0;
    try {
        const { getTokenCountAsync } = ctx();
        if (typeof getTokenCountAsync === 'function') return await getTokenCountAsync(t);
    } catch { /* fall back to the estimate */ }
    return estimateTokens(t);
}

/** A safety margin, since a tokenizer doesn't always count exactly as the provider does: 3 %, at least 200. */
export const marginTokens = (max = getMaxContext()) => Math.max(200, Math.round(max * 0.03));

/**
 * Room kept for the answer: the response length asked for or the user's own setting, whichever
 * is larger (as send() uses), plus the extra room for a reasoning model.
 */
export function answerRoom(responseTokens = 0, { ext } = {}) {
    return Math.max(Number(responseTokens) || 0, getUserResponseLength(), 16) + reasoningRoom(ext);
}

/**
 * Tokens left for context, worked out as the Toolbox does: the user's Max context, minus the room
 * for the answer, minus the rest of the request (`overhead`, the prompt without the context),
 * minus a small safety margin. There is no other cap: everything goes in when it fits.
 * @param {number} [responseTokens]
 * @param {{ ext?: string, overhead?: number, margin?: number } | number} [opts] A number is an explicit margin.
 */
export function contextBudget(responseTokens = 0, opts = {}) {
    const { ext, overhead = 0, margin } = typeof opts === 'number' ? { margin: opts } : (opts ?? {});
    const max = getMaxContext();
    const keep = Number.isFinite(Number(margin)) && margin !== null && margin !== '' ? Number(margin) : marginTokens(max);
    return Math.max(200, Math.floor(max - answerRoom(responseTokens, { ext }) - (Number(overhead) || 0) - keep));
}
