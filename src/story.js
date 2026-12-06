/**
 * "In the story" requests (decision D24): a prompt sent with SillyTavern's full roleplay prompt
 * (preset, cards, persona, world info, Author's Note, history), as the Toolbox's tools do.
 * Ported from the Toolbox. Focused requests (your own message list) use send() instead.
 *
 * - The prompt is SillyTavern's "quiet" instruction, given the role asked for (system, user or
 *   assistant) by a prompt hook (C7), which claims that message so other hooks leave it alone.
 * - Streaming on, or a provider that needs the strict layout: SillyTavern builds the prompt in a
 *   dry run, and the framework's sender sends it on SillyTavern's own connection (streamed, with
 *   reasoning handled and the strict layout on a 400 refusal).
 * - Text Completion (or when the prompt can't be captured): SillyTavern's quiet generation, with
 *   the reasoning setting applied to it.
 * - Either way, a reply that is all reasoning and no answer is asked for once more without
 *   reasoning (Extension Framework → Retry after failed reasoning). Through the framework's
 *   sender (Chat Completion), the reasoning is returned and can first be continued
 *   (Continue unfinished reasoning).
 */
import { ctx } from '../st.js';
import { LOG } from './util.js';
import { getGlobal, get as setting } from './settings.js';
import { addPromptHook } from './hooks.js';
import { isAbort, isRequestRefused } from './errors.js';
import {
    send, needsStrictLayout, refusedError, reasoningOverrides, reasoningExtra, stripReasoning, StallError,
} from './send.js';
import { toast } from './toast.js';

const HOOK_EXT = 'Extension Framework';

/** The quiet prompt waiting for its role, and a dry run capturing SillyTavern's prompt. */
let pending = null;
let capture = null;
let hooked = false;

/**
 * Gives the prompt its role in an outgoing message list. Handles "Squash system messages"
 * merging it into another message. Returns the message, or null if not found.
 */
function setRole(messages, text, role) {
    const target = text.trim();
    for (let i = messages.length - 1; i >= 0; i--) {
        const msg = messages[i];
        if (typeof msg?.content !== 'string') continue;
        if (msg.content.trim() === target) {
            msg.role = role;
            return msg;
        }
        const at = msg.content.lastIndexOf(target);
        if (at !== -1) {
            if (msg.role === role) return msg;
            const rest = (msg.content.slice(0, at) + msg.content.slice(at + target.length)).trim();
            msg.content = rest;
            const own = { role, content: target };
            messages.splice(i + 1, 0, own);
            if (!rest) messages.splice(i, 1);
            return own;
        }
    }
    return null;
}

function install() {
    if (hooked) return;
    hooked = true;
    // Runs first, so later hooks see (and leave alone) the claimed prompt.
    addPromptHook({
        ext: HOOK_EXT,
        priority: 0,
        fn: (api, data) => {
            if (data.dryRun) {
                if (!capture || capture.messages) return;
                const msg = setRole(data.chat, capture.text, capture.role);
                if (msg) api.claim(msg);
                capture.messages = structuredClone(data.chat);
                return;
            }
            if (!pending || pending.applied) return;
            const msg = setRole(data.chat, pending.text, pending.role);
            pending.applied = !!msg;
            if (msg) api.claim(msg);
            else console.debug(LOG, 'Story prompt not found in the outgoing prompt; role left unchanged.');
        },
    });
    // Quiet generation (not streamed): SillyTavern's own request gets the reasoning setting.
    const { eventSource, eventTypes } = ctx();
    const name = eventTypes?.CHAT_COMPLETION_SETTINGS_READY;
    if (!name) return;
    eventSource.on(name, (data) => {
        if (!pending || !data || typeof data !== 'object' || data.dryRun) return;
        const overrides = reasoningOverrides(pending.mode, data);
        Object.assign(data, overrides);
        const extra = reasoningExtra({ source: data.chat_completion_source, model: data.model, overrides });
        if (extra) {
            data.max_tokens = (Number(data.max_tokens) || 0) + extra;
            if (data.max_completion_tokens) data.max_completion_tokens = Number(data.max_completion_tokens) + extra;
        }
    });
}

/**
 * Leaves chat messages from `index` on out of the prompt SillyTavern builds next (a regeneration
 * of an older message sees only what came before it). They are marked hidden only while the
 * prompt is built; the returned function puts them back (also done once the prompt is built).
 * @returns {() => void}
 */
function hideFrom(index) {
    const chat = ctx().chat ?? [];
    if (!Number.isInteger(index) || index < 0 || index >= chat.length) return () => {};
    const hidden = [];
    for (let i = index; i < chat.length; i++) {
        const m = chat[i];
        if (!m || m.is_system) continue;
        m.is_system = true;
        hidden.push(m);
    }
    let restored = false;
    const { eventSource, eventTypes } = ctx();
    const restore = () => {
        if (restored) return;
        restored = true;
        for (const m of hidden) m.is_system = false;
        if (eventTypes?.GENERATE_AFTER_DATA) eventSource?.removeListener?.(eventTypes.GENERATE_AFTER_DATA, restore);
    };
    // SillyTavern's request is built: the messages show again before it is sent.
    if (eventTypes?.GENERATE_AFTER_DATA) eventSource?.on?.(eventTypes.GENERATE_AFTER_DATA, restore);
    return restore;
}

/**
 * SillyTavern builds the full prompt for a quiet generation in a dry run; returns its messages.
 * @param {string} prompt
 * @param {string} role
 * @param {{ before?: number }} [o] Leave chat messages from this index on out of the prompt.
 */
export async function capturePrompt(prompt, role, { before = null } = {}) {
    install();
    capture = { text: prompt, role, messages: null };
    const restore = hideFrom(before);
    try {
        await ctx().generate('quiet', { quiet_prompt: prompt }, true);
        return capture.messages;
    } finally {
        restore();
        capture = null;
    }
}

/**
 * SillyTavern's quiet generation, which doesn't stream: only the time limit without streaming
 * (Extension Framework settings) can tell a stall. Past it, SillyTavern's generation is stopped.
 */
async function quiet(prompt, { role, mode, options, before = null }) {
    install();
    pending = { text: prompt, role, mode, applied: false };
    const restore = hideFrom(before);
    const limit = Number(getGlobal('stallTotal')) || 0;
    let timer = null;
    let stalled = false;
    const stall = new Promise((_, reject) => {
        if (!limit) return;
        timer = setTimeout(() => {
            stalled = true;
            try { ctx().stopGeneration?.(); } catch { /* nothing running */ }
            reject(new StallError(false, 0));
        }, limit * 1000);
    });
    try {
        const text = await Promise.race([ctx().generateQuietPrompt({ quietPrompt: prompt, removeReasoning: true, ...options }), stall]);
        if (stalled) throw new StallError(false, 0);
        return String(text ?? '');
    } finally {
        restore();
        clearTimeout(timer);
        pending = null;
    }
}

/**
 * Sends a prompt "in the story".
 * @param {string} prompt The instruction (macros already applied).
 * @param {object} o
 * @param {string} o.ext The extension (its reasoning setting applies; the connection is always SillyTavern's own).
 * @param {'system'|'user'|'assistant'} [o.role]
 * @param {number} [o.responseLength] At least this many tokens (the user's own setting wins if larger).
 * @param {object} [o.generateOptions] Passed to generateQuietPrompt on the quiet path.
 * @param {(text: string) => void} [o.onUpdate] Streamed text so far (reasoning removed).
 * @param {(r: { phase: string, words?: number }) => void} [o.onReasoning]
 * @param {AbortSignal} [o.signal]
 * @param {'off'|'low'|'chat'} [o.reasoning] Instead of the extension's setting.
 * @param {boolean} [o.inChat] Shown in the chat: SillyTavern's Stop stops it.
 * @param {string} [o.label]
 * @param {number} [o.before] Chat messages from this index on are left out of the prompt (regenerating an older message).
 * @returns {Promise<{ text: string, aborted: boolean, reasoning: string }>} `reasoning` is '' on the quiet path (SillyTavern removes it).
 */
export async function sendInStory(prompt, { ext, role = 'system', responseLength = 0, generateOptions = {}, onUpdate, onReasoning, signal, reasoning, inChat = false, label = '', continues = null, shortAnswer = false, before = null } = {}) {
    if (!ext) throw new Error('Extension Framework: sendInStory() needs { ext }.');
    const c = ctx();
    const mode = reasoning ?? setting(ext, 'reasoningMode');
    const strict = await needsStrictLayout();
    const sendCaptured = (messages, { forceStrict = strict } = {}) => send(messages, {
        ext, maxTokens: responseLength, onUpdate, onReasoning, signal, inChat, label, profileId: '', reasoning: mode, strict: forceStrict, continues, shortAnswer,
    });

    // Chat Completion, streamed or not: SillyTavern builds the prompt (dry run) and the framework
    // sends it, so the reasoning can be shown and continued (quiet generation removes it).
    if (c.mainApi === 'openai') {
        let messages = null;
        try {
            messages = await capturePrompt(prompt, role, { before });
        } catch (error) {
            console.warn(LOG, 'Could not prepare a streaming request; using quiet generation instead.', error);
        }
        if (messages?.length) return sendCaptured(messages);
    }

    // Quiet generation. Stop (the caller's signal) stops SillyTavern's generation.
    const stop = () => { try { c.stopGeneration?.(); } catch { /* nothing running */ } };
    signal?.addEventListener('abort', stop, { once: true });
    const options = { ...generateOptions };
    if (responseLength) options.responseLength = Math.max(Number(options.responseLength) || 0, Number(responseLength) || 0);
    // A stall: once more (if the user chose that), else the error.
    let stallRetried = false;
    const quietWatched = async (p, o) => {
        for (;;) {
            try {
                return await quiet(p, o);
            } catch (error) {
                if (!(error instanceof StallError) || signal?.aborted || stallRetried || getGlobal('stallAction') === 'stop') throw error;
                stallRetried = true;
                console.warn(LOG, `${error.message} Trying once more.`);
                toast(ext, 'warning', `${label ? `${label}: ` : ''}The AI stopped responding, so the request was sent again.`);
                onReasoning?.({ phase: 'retry', reason: 'stall' });
            }
        }
    };
    try {
        let text;
        try {
            text = await quietWatched(prompt, { role, mode, options, before });
            if (!stripReasoning(text) && !signal?.aborted && setting(ext, 'retryAfterReasoning') !== false) {
                console.info(LOG, 'No answer; asking again without reasoning.');
                onReasoning?.({ phase: 'retry' });
                text = await quietWatched(`${prompt}\n\nAnswer directly, without reasoning first.`, { role, mode: 'off', options, before });
            }
        } catch (error) {
            if (signal?.aborted || isAbort(error)) return { text: '', aborted: true, reasoning: '' };
            if (error instanceof StallError || !isRequestRefused(error) || c.mainApi !== 'openai') throw error;
            // Refused: the same prompt, built by SillyTavern, sent in the strict layout.
            console.warn(LOG, 'The provider refused the request; trying again with a strict message layout.', error);
            const messages = await capturePrompt(prompt, role, { before }).catch(() => null);
            if (!messages?.length) throw refusedError(error, []);
            return sendCaptured(messages, { forceStrict: true });
        }
        if (signal?.aborted) return { text: stripReasoning(text), aborted: true, reasoning: '' };
        const clean = stripReasoning(text);
        onUpdate?.(clean);
        return { text: clean, aborted: false, reasoning: '' };
    } finally {
        signal?.removeEventListener('abort', stop);
    }
}

/** The same, resolving to the text; a stop throws an AbortError whose `partial` holds the text so far. */
export async function sendInStoryText(prompt, o = {}) {
    const { text, aborted } = await sendInStory(prompt, o);
    if (aborted) {
        const error = new DOMException('Stopped', 'AbortError');
        error.partial = text;
        throw error;
    }
    return text;
}
