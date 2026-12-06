/**
 * Plain-language error messages (decision D30).
 */

/** The error's own text, following causes. */
export function errorMessage(error) {
    if (!error) return 'Unknown error';
    if (typeof error === 'string') return error;
    const cause = error.cause && error.cause !== error ? ` (${errorMessage(error.cause)})` : '';
    if (error.message) return error.message + cause;
    if (error.error?.message) return error.error.message;
    try {
        return JSON.stringify(error);
    } catch {
        return String(error);
    }
}

const textOf = (err) => `${err?.message ?? ''} ${err?.error?.message ?? ''} ${err?.cause?.message ?? ''} ${typeof err === 'string' ? err : ''}`;

export const isAbort = (err) => err?.name === 'AbortError' || err?.cause?.name === 'AbortError';

/** The request is longer than the model's context window. */
export function isContextTooLong(err) {
    return /context[_ ]?(length|window|size)|maximum context|prompt is too long|input is too long|too many (input|prompt) tokens|reduce the length of the (messages|prompt)|exceeds? the (model'?s? )?(context|token limit)|input tokens exceed/i.test(textOf(err));
}

/** The provider refused the request (400 Bad Request or similar). */
export function isRequestRefused(err) {
    if (!err || isAbort(err)) return false;
    if (err.status === 400 || err.response?.status === 400) return true;
    return /\b400\b|bad request|invalid_request|illegal|messages? (parameter|field|role)|alternate|must (start|end) with|roles? must/i.test(textOf(err));
}

export const isRateLimited = (err) => err?.status === 429 || /\b429\b|rate.?limit|too many requests|quota/i.test(textOf(err));

export const isNoConnection = (err) => /failed to fetch|networkerror|network error|ECONNREFUSED|not connected|no connection|api is not connected/i.test(textOf(err));

/**
 * A plain sentence for the user: refusal, context too long, no connection, rate limit or stop.
 * Falls back to the error's own message.
 */
export function explainError(err) {
    if (isAbort(err)) return 'Stopped.';
    const said = errorMessage(err).replace(/\s+/g, ' ').trim().slice(0, 300);
    if (isContextTooLong(err)) return `The request is longer than your model's context window. Send less context (fewer messages or lorebook entries), or raise Max context in SillyTavern. The provider said: ${said}`;
    if (isRateLimited(err)) return `Your AI provider is limiting requests right now (rate limit or quota). Wait a little and try again. The provider said: ${said}`;
    if (isNoConnection(err)) return `SillyTavern couldn't reach your AI provider. Check that the API is connected. Details: ${said}`;
    if (isRequestRefused(err)) return `Your AI provider refused the request (400 Bad Request). Setting "Prompt Post-Processing" to "Strict" in SillyTavern's connection settings often helps. The provider said: ${said}`;
    return said;
}
