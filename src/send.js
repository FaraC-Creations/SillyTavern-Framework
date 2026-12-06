/**
 * Sending focused requests (decisions D22–D27).
 *
 * A focused request is a message list an extension builds itself (generators, image prompts,
 * covers), as opposed to an "in the story" request that needs SillyTavern's full roleplay
 * prompt. One sender for all of them:
 * - With a connection profile chosen (framework default or the extension's own): Connection
 *   Manager's request service.
 * - Otherwise the current connection: Chat Completion through SillyTavern's own request builder,
 *   or Text Completion through its streamer; streamed when the user streams chat replies.
 * - Last resort: generateRaw (no streaming).
 *
 * Reasoning ("thinking") follows the reasoning setting (D25). Every request is registered while
 * it runs (D26): an extension's own Stop cancels only its work; SillyTavern's Stop button
 * cancels only requests that show in the chat. Nothing emits SillyTavern's stop event.
 * A stopped request keeps the text it had so far (D27).
 */
import { ctx, getOpenAI, getTextGen, script } from '../st.js';
import { LOG } from './util.js';
import { get as setting, getGlobal, setGlobal } from './settings.js';
import { isAbort, isRequestRefused, errorMessage } from './errors.js';
import { toast } from './toast.js';

export class GenerationError extends Error { }

/** The AI stopped responding (see the stalled-response settings). */
export class StallError extends GenerationError {
    constructor(streaming, hadData) {
        super(streaming
            ? (hadData ? 'The AI stopped responding partway through its answer.' : 'The AI didn\'t start responding.')
            : 'The AI didn\'t answer within the time limit.');
        this.name = 'StallError';
        this.stalled = true;
    }
}

/* ------------------------------------------------------------- connection -- */

/** Connection profiles that use Chat Completion ([] when Connection Manager is off). */
export function getChatCompletionProfiles() {
    try {
        const c = ctx();
        if (c.extensionSettings?.disabledExtensions?.includes('connection-manager')) return [];
        const profiles = c.ConnectionManagerRequestService?.getSupportedProfiles?.() ?? [];
        return profiles.filter((p) => c.CONNECT_API_MAP?.[p.api]?.selected === 'openai');
    } catch (error) {
        console.debug(LOG, 'No connection profiles available', error);
        return [];
    }
}

/** True when the current connection streams chat replies. */
export async function isStreamingEnabled() {
    const c = ctx();
    if (c.mainApi === 'openai') {
        const openai = await getOpenAI();
        return !!(openai.oai_settings ?? c.chatCompletionSettings)?.stream_openai;
    }
    if (c.mainApi === 'textgenerationwebui') return !!c.textCompletionSettings?.streaming;
    return false;
}

/** The model's context window in tokens. */
export function getMaxContext() {
    const c = ctx();
    if (c.mainApi === 'openai') return Number(c.chatCompletionSettings?.openai_max_context) || Number(c.maxContext) || 8192;
    return Number(c.maxContext) || 8192;
}

/** The user's own response length setting. */
export function getUserResponseLength() {
    const c = ctx();
    if (c.mainApi === 'openai') return Number(c.chatCompletionSettings?.openai_max_tokens) || 0;
    return Number(c.amountGen) || 0;
}

/* -------------------------------------------------------------- reasoning -- */

export const REASONING_MODES = Object.freeze([
    { value: 'off', label: 'Off where possible' },
    { value: 'low', label: 'Low' },
    { value: 'chat', label: 'Same as chat' },
]);

const REASONING_OFF = Object.freeze({ include_reasoning: false, reasoning_effort: 'min' });
/** JSON mode with any object (the shape is in the prompt). */
const JSON_ANY = Object.freeze({ name: 'json_object', description: 'A JSON object', strict: false, value: { type: 'object' } });
const HIGH_EFFORT = new Set(['medium', 'high', 'max']);
/** Model names that think (or may think) even when asked not to. */
const REASONING_MODEL = /(deepseek-reasoner|deepseek-r1|\br1\b|(^|[/:-])o[1-9](-|$|\b)|gpt-5|gemini-(2\.5|3)|thinking|reason|qwq|qwen-?3|glm-4\.[5-9]|glm-[5-9]|grok-3-mini|grok-4|magistral|kimi-k2-thinking|claude-(3-7|sonnet-4|opus-4|haiku-4|4))/i;
/** Sources whose thinking include_reasoning: false switches off (unless the model always thinks). */
const SWITCHABLE = new Set(['zai', 'deepseek', 'moonshot']);
const ALWAYS_THINKS = /(deepseek-reasoner|deepseek-r1|\br1\b|thinking)/i;

/** Payload fields that turn reasoning down for this request ({} for "same as chat"). */
export function reasoningOverrides(mode, chatSettings) {
    if (mode === 'chat') return {};
    const out = {};
    if (mode === 'off') out.include_reasoning = false;
    if (HIGH_EFFORT.has(String(chatSettings?.reasoning_effort ?? ''))) out.reasoning_effort = 'low';
    return out;
}

/** Extra response room for a model that may still think (0 for models that don't reason). */
export function reasoningExtra({ source, model, overrides, ext = null }) {
    const extra = Math.max(0, Number(setting(ext, 'reasoningExtra')) || 0);
    if (!extra) return 0;
    const name = String(model ?? '');
    if (!REASONING_MODEL.test(name)) return 0;
    if (SWITCHABLE.has(String(source)) && overrides?.include_reasoning === false && !ALWAYS_THINKS.test(name)) return 0;
    return extra;
}

/**
 * The reasoning room send() would add for this extension's connection, for budgeting before
 * sending (the model is read from the connection profile, or SillyTavern's current model).
 * When the model can't be told, the room is kept.
 */
export function reasoningRoom(ext) {
    const extra = Math.max(0, Number(setting(ext, 'reasoningExtra')) || 0);
    if (!extra) return 0;
    const c = ctx();
    const profile = ext ? setting(ext, 'profileId') : null;
    let model = '';
    try {
        if (profile) model = getChatCompletionProfiles().find((p) => p.id === profile)?.model ?? '';
        else if (c.mainApi === 'openai') {
            const openai = getOpenAI.loaded();
            if (!openai) void getOpenAI(); // next time it's known
            model = openai?.getChatCompletionModel?.(openai.oai_settings ?? c.chatCompletionSettings) ?? c.getChatCompletionModel?.() ?? '';
        }
        else return 0; // Text Completion requests get no reasoning room
    } catch { /* keep the room */ }
    model = String(model ?? '');
    if (!model) return extra;
    // Whether "off" really stops it depends on the provider, so the room stays for reasoning models.
    return REASONING_MODEL.test(model) ? extra : 0;
}

/**
 * An effort level any provider takes, for requests SillyTavern doesn't build from its own
 * settings (connection profiles): its "min", "max" and "auto" aren't every provider's words.
 */
function portableOverrides(overrides) {
    if (!('reasoning_effort' in overrides)) return overrides;
    const out = { ...overrides };
    const e = String(out.reasoning_effort);
    if (e === 'auto') delete out.reasoning_effort;
    else if (e === 'min' || e === 'minimal') out.reasoning_effort = 'low';
    else if (e === 'max') out.reasoning_effort = 'high';
    return out;
}

/** Runs `fn` with some of SillyTavern's Chat Completion settings changed, then puts them back. */
async function withChatSettings(settings, changes, fn) {
    const saved = [];
    for (const [key, value] of Object.entries(changes)) {
        if (!settings || value === undefined) continue;
        saved.push([key, Object.hasOwn(settings, key), settings[key]]);
        settings[key] = value;
    }
    try {
        return await fn();
    } finally {
        for (const [key, had, value] of saved.reverse()) {
            if (had) settings[key] = value;
            else delete settings[key];
        }
    }
}

/* ------------------------------------------------------------ strict layout -- */

/** Providers known to refuse System messages after the start of the chat. */
const STRICT_SOURCES = new Set(['zai']);

const isEmptyContent = (content) => (typeof content === 'string' ? !content.trim() : Array.isArray(content) ? !content.length : true);

/**
 * The layout the strictest providers accept (from the Toolbox): System only at the start, then
 * User and Assistant taking turns, starting and ending with User. Names are folded into the
 * text. Nothing is dropped except empty messages.
 */
export function strictLayout(messages) {
    const out = [];
    let started = false;
    for (const m of messages ?? []) {
        if (!m || isEmptyContent(m.content)) continue;
        let role = ['system', 'user', 'assistant'].includes(m.role) ? m.role : 'user';
        if (role === 'system' && started) role = 'user';
        if (role !== 'system') started = true;
        let content = typeof m.content === 'string' || Array.isArray(m.content) ? m.content : String(m.content ?? '');
        if (m.name && typeof content === 'string' && role !== 'system' && !content.startsWith(`${m.name}:`)) content = `${m.name}: ${content}`;
        const last = out[out.length - 1];
        if (last && last.role === role && typeof last.content === 'string' && typeof content === 'string') last.content += `\n\n${content}`;
        else out.push({ role, content });
    }
    const firstTurn = out.findIndex((m) => m.role !== 'system');
    if (firstTurn === -1) out.push({ role: 'user', content: 'Begin.' });
    else if (out[firstTurn].role === 'assistant') out.splice(firstTurn, 0, { role: 'user', content: '[Start of the story]' });
    if (out[out.length - 1].role !== 'user') out.push({ role: 'user', content: 'Continue.' });
    return out;
}

/** Whether SillyTavern's own Chat Completion connection needs the strict layout from the start. */
export async function needsStrictLayout() {
    if (ctx().mainApi !== 'openai') return false;
    try {
        const openai = await getOpenAI();
        return STRICT_SOURCES.has(openai?.oai_settings?.chat_completion_source);
    } catch {
        return false;
    }
}

/** The provider's own words from an error, if it gave any. */
function providerMessage(err) {
    const raw = errorMessage(err);
    const json = raw.match(/\{[\s\S]*\}/);
    if (json) {
        try {
            const data = JSON.parse(json[0]);
            const msg = data?.error?.message ?? data?.message ?? data?.error;
            if (typeof msg === 'string' && msg) return msg;
        } catch { /* not JSON */ }
    }
    return raw;
}

/** A plain explanation of a request refused even in the strict layout. */
export function refusedError(err, messages = []) {
    const said = providerMessage(err).replace(/\s+/g, ' ').trim().slice(0, 300);
    let who = '';
    const index = said.match(/messages\[(\d+)\]\.name/);
    if (index && messages?.[Number(index[1])]?.name) {
        who = ` It objected to the name "${messages[Number(index[1])].name}" on one of the messages; some providers only accept names made of letters, digits, _ and -.`;
    }
    const friendly = new GenerationError(`Your AI provider refused the request (400 Bad Request).${who} It was tried again with a simpler message layout (System only at the start, ending with a User message), and that was refused too. Try setting the prompt's role to User, or set "Prompt Post-Processing" to "Strict" in SillyTavern's connection settings. The provider said: ${said || 'nothing more.'}`);
    friendly.cause = err;
    return friendly;
}

/** Removes reasoning blocks some models write inline, including one still open. */
export function stripReasoning(text) {
    return String(text ?? '')
        .replace(/<(think|thinking|reasoning)>[\s\S]*?<\/\1>/gi, '')
        .replace(/<(think|thinking|reasoning)>[\s\S]*$/i, '')
        .replace(/^[\s\S]*?<\/(think|thinking)>/i, (m) => (/<(think|thinking)>/i.test(m) ? m : ''))
        .trim();
}

/** Reasoning a model put inline in its text, or ''. */
export function inlineReasoning(text) {
    const t = String(text ?? '');
    const closed = [...t.matchAll(/<(think|thinking|reasoning)>([\s\S]*?)<\/\1>/gi)].map((m) => m[2]).join('\n');
    if (closed) return closed.trim();
    const open = t.match(/<(think|thinking|reasoning)>([\s\S]*)$/i);
    if (open) return open[2].trim();
    const leading = t.match(/^([\s\S]*?)<\/(think|thinking)>/i);
    return leading ? leading[1].trim() : '';
}

/** The request again, with the earlier reasoning in it and a request for only the answer. */
export function messagesAfterReasoning(messages, reasoning) {
    const note = `Your previous reasoning:\n${String(reasoning).trim()}\n\nYou have already reasoned about this. Do not reason or think again. Output only the answer, in the format asked for above.`;
    const out = messages.map((m) => ({ ...m }));
    const last = out[out.length - 1];
    if (last?.role === 'user') last.content = `${last.content}\n\n${note}`;
    else out.push({ role: 'user', content: note });
    return out;
}

/**
 * The request again, with the reasoning so far in it, asking the model to carry on reasoning
 * from where it stopped and then answer (Extension Framework → Continue unfinished reasoning).
 */
export function messagesContinuingReasoning(messages, reasoning) {
    const note = `Your reasoning so far, which stopped before you gave an answer:\n${String(reasoning).trim()}\n\nContinue this reasoning from where it stops. Do not repeat it or start it over. When you have finished reasoning, give the answer, in the format asked for above.`;
    const out = messages.map((m) => ({ ...m }));
    const last = out[out.length - 1];
    if (last?.role === 'user') last.content = `${last.content}\n\n${note}`;
    else out.push({ role: 'user', content: note });
    return out;
}

/** Reasoning tokens, estimated from the text (about 3.5 characters a token, as the reasoning budget counts). */
export const reasoningTokens = (text) => Math.ceil(String(text ?? '').length / 3.5);

/**
 * The short-output cutoff (Extension Framework → Reasoning): the share of the output room that must
 * still be left when reasoning ends, as a fraction (0 = off). Off while Retry after failed reasoning
 * is off, since the cutoff ends in that retry.
 */
export function cutoffShare(ext = null) {
    if (setting(ext, 'retryAfterReasoning') === false) return 0;
    const pct = Number(setting(ext, 'reasoningCutoff'));
    return Number.isFinite(pct) && pct > 0 ? Math.min(pct, 100) / 100 : 0;
}

/** Whether reasoning of this length leaves too little of `maxOut` for the answer. */
export function cutoffReached(reasoning, maxOut, share = cutoffShare()) {
    if (!share || !maxOut || !String(reasoning ?? '').trim()) return false;
    return maxOut - reasoningTokens(reasoning) < maxOut * share;
}

/** Status text for the retry: after a stall, Answer now, a cutoff, or reasoning with no answer. */
export function retryText({ reason } = {}) {
    if (reason === 'stall') return 'The AI stopped responding; sending the request again…';
    if (reason === 'answerNow') return 'Answering now from the reasoning so far…';
    if (reason === 'cutoff') return 'Little room was left after reasoning; asking for the answer without it…';
    return 'No answer after reasoning; asking again without it…';
}

/** Text for a continue: "Reasoning stopped before an answer; continuing it (1 of 2)…". */
export function continueText({ attempt, of } = {}) {
    return `Reasoning stopped before an answer; continuing it${attempt ? ` (${attempt}${of ? ` of ${of}` : ''})` : ''}…`;
}

/** Status text for reasoning progress: "Generating: thinking… (N words of reasoning)". */
export function reasoningStatus(setText, base) {
    return ({ phase, words, seconds, reason, attempt, of }) => {
        if (phase === 'thinking') setText(`${base.replace(/…$/, '')}: thinking… (${Number(words || 0).toLocaleString()} words of reasoning)`);
        else if (phase === 'continue') setText(continueText({ attempt, of }));
        else if (phase === 'waiting') setText(`${base.replace(/…$/, '')}: no response for ${Number(seconds || 0)} s…`);
        else if (phase === 'retry') setText(retryText({ reason }));
        else if (phase === 'writing') setText(base);
    };
}

/* ------------------------------------------------------------- streaming -- */

export const UPDATE_INTERVAL_MS = 100;

/**
 * Passes on the newest text at most 10 times a second, on an animation frame (each redraw in a
 * popup also redraws SillyTavern's blurred backdrop). cancel() drops anything still waiting.
 */
export function throttleUpdates(onUpdate) {
    let pending = null;
    let timer = null;
    let frame = null;
    let last = 0;
    const deliver = () => {
        timer = null;
        frame = null;
        if (pending === null) return;
        const text = pending;
        pending = null;
        last = performance.now();
        try { onUpdate?.(text); } catch (error) { console.warn(LOG, error); }
    };
    const schedule = () => {
        if (timer || frame) return;
        const wait = Math.max(0, UPDATE_INTERVAL_MS - (performance.now() - last));
        timer = setTimeout(() => {
            timer = null;
            frame = typeof requestAnimationFrame === 'function' && document.visibilityState === 'visible'
                ? requestAnimationFrame(deliver)
                : (deliver(), null);
        }, wait);
    };
    return {
        push(text) {
            if (!onUpdate) return;
            pending = text;
            schedule();
        },
        /** Delivers anything still waiting now. */
        flush() {
            clearTimeout(timer);
            if (frame) cancelAnimationFrame(frame);
            if (pending !== null) deliver();
            timer = null;
            frame = null;
        },
        cancel() {
            clearTimeout(timer);
            if (frame) cancelAnimationFrame(frame);
            timer = null;
            frame = null;
            pending = null;
        },
    };
}

const wordCount = (t) => (String(t ?? '').match(/\S+/g) ?? []).length;

async function* iterate(result) {
    const source = typeof result === 'function' ? result() : result;
    if (source && typeof source[Symbol.asyncIterator] === 'function') {
        for await (const chunk of source) yield chunk;
    }
}

/** Reads a response (streamed or not) into { text, reasoning }, reporting progress. */
async function consume(result, onText, onReasoning, onChunk = () => {}, cap = null, cut = null) {
    let reasoning = '';
    let writing = false;
    let reported = '';
    const report = (text) => {
        if (!onReasoning || writing) return;
        // The reasoning (all of it, also what came with the first words of the answer), then 'writing'.
        const r = reasoning || inlineReasoning(text);
        if (r && r !== reported) { reported = r; onReasoning({ phase: 'thinking', words: wordCount(r), text: r }); }
        if (stripReasoning(text)) { writing = true; onReasoning({ phase: 'writing' }); }
    };
    if (typeof result === 'function' || (result && typeof result[Symbol.asyncIterator] === 'function')) {
        let text = '';
        onChunk('stream');
        for await (const chunk of iterate(result)) {
            onChunk('data');
            text = chunk?.text ?? text;
            reasoning = chunk?.state?.reasoning ?? reasoning;
            // Short-output cutoff: the reasoning has ended (the answer starts) and too little of the
            // output room is left for the answer. Stop before any of the answer is shown; send()
            // asks again without reasoning. (Reasoning that never ends is for the continues.)
            if (cut && !cut.checked && stripReasoning(text)) {
                cut.checked = true;
                const r = reasoning || inlineReasoning(text);
                if (cutoffReached(r, cut.maxOut, cut.share)) {
                    cut.hit = true;
                    if (onReasoning && r !== reported) onReasoning({ phase: 'thinking', words: wordCount(r), text: r });
                    cut.stop?.();
                    return { text: '', reasoning: r };
                }
            }
            onText(text);
            report(text);
            // Thinking past the cap with no answer yet: stop here; send() asks again without reasoning.
            if (cap?.tokens && !stripReasoning(text)) {
                const thought = reasoning || inlineReasoning(text);
                if (thought && (cap.used || 0) + Math.ceil(thought.length / 3.5) > cap.tokens) {
                    cap.hit = true;
                    cap.stop?.();
                    break;
                }
            }
        }
        return { text, reasoning: reasoning || inlineReasoning(text) };
    }
    onChunk('data');
    const text = typeof result === 'string' ? result : (result?.content ?? '');
    reasoning = (typeof result === 'object' && result?.reasoning) || inlineReasoning(text);
    onText(text);
    report(text);
    return { text, reasoning };
}

const lengthRefused = (error) => /max[_ ]?(completion_)?tokens|maximum|too (large|long|many)|exceed|out of range|invalid.*(length|tokens)|400/i.test(String(error?.message ?? error));

/* -------------------------------------------------------------- registry -- */

const running = new Map();
let runCounter = 0;
let stopHooked = false;

function hookStopButton() {
    if (stopHooked) return;
    const { eventSource, eventTypes } = ctx();
    if (!eventSource || !eventTypes?.GENERATION_STOPPED) return;
    stopHooked = true;
    // SillyTavern's Stop button: only requests that show in the chat (D26).
    eventSource.on(eventTypes.GENERATION_STOPPED, () => {
        for (const r of running.values()) if (r.inChat) r.controller.abort();
    });
}

/** Requests running now: [{ id, ext, label, inChat, started }]. */
export function runningRequests(ext = null) {
    return [...running.entries()].filter(([, r]) => !ext || r.ext === ext).map(([id, r]) => ({ id, ext: r.ext, label: r.label, inChat: r.inChat, started: r.started }));
}

/* ---------------------------------------------------------- answer now -- */

/**
 * Requests whose model is thinking right now (reasoning streaming, no answer yet), which
 * Answer now can stop: id → { ext, label, inChat, answer() }. Chat replies streamed by
 * SillyTavern register here too (chat-retry.js). Changes fire `stframework:thinking`.
 */
const thinkingNow = new Map();

/** Marks a request as thinking (entry) or not (null). */
export function setThinking(id, entry) {
    const had = thinkingNow.has(id);
    if (entry) thinkingNow.set(id, entry);
    else thinkingNow.delete(id);
    if (had !== !!entry) {
        document.dispatchEvent(new CustomEvent('stframework:thinking', { detail: { count: thinkingNow.size } }));
    }
}

/** Requests thinking now: [{ id, ext, label, inChat }]. */
export function thinkingRequests({ ext = null, inChat = null } = {}) {
    return [...thinkingNow.entries()]
        .filter(([, r]) => (!ext || r.ext === ext) && (inChat === null || !!r.inChat === inChat))
        .map(([id, r]) => ({ id, ext: r.ext, label: r.label, inChat: !!r.inChat }));
}

/**
 * Answer now: stops the thinking and asks for the answer right away, with reasoning off and the
 * reasoning so far included (as Retry after failed reasoning does, whatever that setting is).
 * With no filter: the chat's (SillyTavern's reply, and requests that show in the chat), or if
 * none of those is thinking, every request that is. Returns how many were answered.
 */
export function answerNow({ id = null, ext = null } = {}) {
    let targets = [...thinkingNow.entries()].filter(([rid, r]) => (id ? rid === id : (!ext || r.ext === ext)));
    if (!id && !ext) {
        const chat = targets.filter(([, r]) => r.inChat);
        if (chat.length) targets = chat;
    }
    let n = 0;
    for (const [, r] of targets) {
        try { if (r.answer()) n++; } catch (error) { console.warn(LOG, error); }
    }
    return n;
}

/** Stops one request by id, or every request of an extension. */
export function stopRequests({ id = null, ext = null } = {}) {
    for (const [rid, r] of running) if ((id && rid === id) || (!id && ext && r.ext === ext)) r.controller.abort();
}

/* ------------------------------------------------------------------ send -- */

/**
 * Sends a focused request.
 * @param {{role:string, content:string}[]} messages
 * @param {object} o
 * @param {string} o.ext The extension sending it (its reasoning and connection settings apply).
 * @param {number} [o.maxTokens] Response length to allow at least (the user's own setting wins if larger).
 * @param {(text:string)=>void} [o.onUpdate] The answer so far (reasoning removed), at most 10 times a second.
 * @param {(r:{phase:'thinking'|'writing'|'retry'|'continue'|'waiting', words?:number, text?:string, seconds?:number, reason?:'stall', attempt?:number, of?:number})=>void} [o.onReasoning]
 *   'thinking': the reasoning so far (`text`, all of it, continues included); 'waiting': no data for `seconds`;
 *   'retry' with reason 'stall': sent again after a stall; 'continue': reasoning stopped before an answer
 *   and the model is asked to carry on (`attempt` of `of`); 'retry': asked again with reasoning off
 *   (reason 'cutoff': the reasoning ended with too little output room left, see the short-output cutoff).
 * @param {AbortSignal} [o.signal] The caller's own Stop.
 * @param {boolean} [o.inChat=false] The result shows in the chat: SillyTavern's Stop button stops it too.
 * @param {string} [o.label] What it is, for runningRequests().
 * @param {string} [o.profileId] Overrides the connection setting for this request.
 * @param {'off'|'low'|'chat'} [o.reasoning] Overrides the reasoning setting for this request.
 * @param {object|true} [o.json] JSON mode: a json_schema ({ name, value, strict }) or true for any object. A connection that refuses it gets the request again without it, and is remembered.
 * @param {'off'|'auto'|'min'|'low'|'medium'|'high'|'max'} [o.effort] An explicit reasoning effort for this request (instead of the reasoning setting).
 * @param {number} [o.reasoningCap] Tokens of thinking allowed before an answer starts (streamed); past it the thinking is stopped and the request sent again with reasoning off, the thinking included.
 * @param {number} [o.reasoningRoom] Extra response room for reasoning (instead of the framework's "Extra tokens for reasoning").
 * @param {string} [o.continueFrom] Reasoning from a reply that already came back without an answer (e.g. a chat
 *   message): skips the first request and goes straight to the continues and the retry, from this reasoning.
 * @param {(messages:object[], reasoning:string)=>object[]} [o.continueMessages] Builds a continue's request (default: messagesContinuingReasoning).
 * @param {(messages:object[], reasoning:string)=>object[]} [o.retryMessages] Builds the retry's request (default: messagesAfterReasoning).
 * @param {boolean} [o.shortAnswer=false] The answer is short (a name, a choice, a number): exempt from the short-output
 *   cutoff, since a short answer fits in what is left after reasoning.
 * @param {number} [o.continues] Continues of unfinished reasoning for this request (instead of the setting).
 * @param {boolean} [o.retry] Retry after failed reasoning for this request (instead of the setting).
 * @returns {Promise<{text:string, aborted:boolean, reasoning:string}>} `reasoning`: the model's reasoning ('' when none was sent), continues included.
 */
export async function send(messages, {
    ext, maxTokens = 0, onUpdate, onReasoning, signal, inChat = false, label = '', profileId, reasoning, strict: forceStrict = false,
    json = null, effort = null, reasoningCap = 0, reasoningRoom: roomOverride = null,
    continueFrom = null, continueMessages = messagesContinuingReasoning, retryMessages = messagesAfterReasoning,
    shortAnswer = false, continues: continuesOverride = null, retry: retryOverride = null,
} = {}) {
    if (!ext) throw new Error('Extension Framework: send() needs { ext }.');
    hookStopButton();
    const c = ctx();
    const profile = profileId ?? setting(ext, 'profileId');
    const mode = reasoning ?? setting(ext, 'reasoningMode');
    const stream = await isStreamingEnabled();
    const responseLength = Math.max(Number(maxTokens) || 0, getUserResponseLength(), 16);

    const controller = new AbortController();
    const onAbort = () => controller.abort();
    signal?.addEventListener('abort', onAbort, { once: true });
    if (signal?.aborted) controller.abort();
    const id = `r${++runCounter}`;
    running.set(id, { ext, label, controller, inChat, started: Date.now() });
    const sig = controller.signal;

    let latest = '';
    const shown = throttleUpdates(onUpdate);
    const thinking = throttleUpdates(onReasoning);
    const track = (text) => {
        latest = text;
        const answer = stripReasoning(text);
        if (answer || !/<(think|thinking|reasoning)>/i.test(text)) shown.push(answer);
    };
    /** Reasoning from earlier attempts this one continues; the reasoning seen so far, for the result. */
    let reasoningBase = '';
    let lastThought = '';
    const joinThought = (a, b) => [String(a ?? '').trim(), String(b ?? '').trim()].filter(Boolean).join('\n\n');
    // Answer now: while this attempt's model is thinking (reasoning on, no answer yet), it can be
    // stopped and the answer asked for at once from the reasoning so far.
    let attemptThought = '';
    let attemptReasoningOn = false;
    let answerNowHit = false;
    let answerResolve = null;
    const answerNowFn = () => {
        if (!attemptReasoningOn || !answerResolve || answerNowHit || sig.aborted) return false;
        answerNowHit = true;
        const resolve = answerResolve;
        answerResolve = null;
        setThinking(id, null);
        console.info(LOG, 'Answer now: stopping the reasoning and asking for the answer from it.');
        attempt.ac?.abort();
        resolve({ text: '', reasoning: attemptThought });
        return true;
    };
    const reasoningReport = (r) => {
        if (r.phase === 'thinking') {
            attemptThought = String(r.text ?? '');
            const all = joinThought(reasoningBase, r.text);
            lastThought = all;
            const canAnswer = attemptReasoningOn && !!answerResolve && !answerNowHit;
            if (canAnswer) setThinking(id, { ext, label, inChat, answer: answerNowFn });
            if (onReasoning) thinking.push({ ...r, text: all, words: wordCount(all), answerNow: canAnswer ? answerNowFn : null });
            return;
        }
        setThinking(id, null);
        if (!onReasoning) return;
        thinking.flush(); // the last of the reasoning first, then this
        onReasoning(r);
    };

    /** This request's reasoning payload: off (forced), an explicit effort level, or the mode. */
    const overridesFor = (forceOff, chatSettings) => {
        if (forceOff) return REASONING_OFF;
        if (effort) return effort === 'off' ? REASONING_OFF : { include_reasoning: true, reasoning_effort: effort };
        return reasoningOverrides(mode, chatSettings);
    };
    const extraFor = (forceOff, info) => (roomOverride !== null && roomOverride !== undefined
        ? (forceOff || effort === 'off' ? 0 : Math.max(0, Number(roomOverride) || 0))
        : reasoningExtra({ ...info, ext }));

    /** JSON mode: asked for where the connection takes it; one that refuses it is remembered. */
    const schema = json === true ? JSON_ANY : (json || null);
    let useJson = !!schema;
    const connectionKey = () => (profile ? `profile:${profile}` : `${c.mainApi}:${getOpenAI.loaded()?.oai_settings?.chat_completion_source ?? ''}:${getOpenAI.loaded()?.getChatCompletionModel?.(getOpenAI.loaded()?.oai_settings) ?? ''}`);
    if (useJson && (getGlobal('jsonUnsupported') ?? {})[connectionKey()]) useJson = false;
    const jsonFields = () => (useJson && schema ? { json_schema: schema } : {});
    let cap = null;
    /** The short-output cutoff for the current attempt; whether it stopped one. */
    let cut = null;
    let cutHit = false;

    /**
     * Stalled responses (Extension Framework settings): each attempt has its own abort, and a
     * watchdog that counts silence, not length. Before anything arrives it waits "for the first
     * response" (streaming) or the time limit (no streaming); once data flows, only while the
     * response is quiet. After 15 s of silence it reports { phase: 'waiting', seconds }.
     */
    let attempt = { signal: sig, streaming: stream, live: true };
    let heartbeat = () => {};
    /** Text from an attempt that was given up on (one that can't be aborted) is ignored. */
    const liveTrack = () => {
        const mine = attempt;
        return (text) => { if (mine.live) track(text); };
    };
    const watch = async (go) => {
        const ac = new AbortController();
        const forward = () => ac.abort();
        sig.addEventListener('abort', forward, { once: true });
        const started = Date.now();
        let lastData = 0;
        let stalled = false;
        let waitingShown = false;
        let giveUp = () => {};
        const stallSignal = new Promise((_, reject) => { giveUp = () => reject(new StallError(attempt.streaming, lastData)); });
        stallSignal.catch(() => {});
        // Stop ends the wait at once, even for a request that can't be aborted (no streaming).
        const stopSignal = new Promise((_, reject) => {
            if (sig.aborted) reject(new DOMException('Stopped', 'AbortError'));
            else sig.addEventListener('abort', () => reject(new DOMException('Stopped', 'AbortError')), { once: true });
        });
        stopSignal.catch(() => {});
        // Answer now ends this attempt with the reasoning so far (see answerNowFn).
        attemptThought = '';
        const answerSignal = new Promise((resolve) => { answerResolve = resolve; });
        attempt = { signal: ac.signal, streaming: stream, live: true, ac };
        const mine = attempt;
        heartbeat = (kind) => {
            if (kind === 'stream') attempt.streaming = true;
            lastData = Date.now();
            if (waitingShown) { waitingShown = false; onReasoning?.({ phase: 'writing' }); }
        };
        const timer = setInterval(() => {
            const now = Date.now();
            const quietFor = (now - (lastData || started)) / 1000;
            const limit = Number(lastData && attempt.streaming ? getGlobal('stallQuiet') : attempt.streaming ? getGlobal('stallFirst') : getGlobal('stallTotal')) || 0;
            const elapsed = attempt.streaming ? quietFor : (now - started) / 1000;
            if (attempt.streaming && quietFor >= 15 && onReasoning) {
                waitingShown = true;
                onReasoning({ phase: 'waiting', seconds: Math.floor(quietFor) });
            }
            if (limit > 0 && elapsed >= limit && !stalled) {
                stalled = true;
                ac.abort();
                giveUp(); // a request that can't be aborted (no streaming) is left to finish unheard
            }
        }, 1000);
        try {
            const result = await Promise.race([go(), stallSignal, stopSignal, answerSignal]);
            if (stalled) throw new StallError(attempt.streaming, lastData);
            return result;
        } catch (error) {
            if (stalled && !sig.aborted) throw new StallError(attempt.streaming, lastData);
            throw error;
        } finally {
            answerResolve = null;
            setThinking(id, null);
            clearInterval(timer);
            mine.live = false;
            sig.removeEventListener('abort', forward);
            heartbeat = () => {};
        }
    };

    /** Sends with extra room for reasoning; if the provider refuses that length, once more without it. */
    const withRetry = async (extra, sendWith) => {
        // The output room actually asked for, for the short-output cutoff.
        const go = (length) => { if (cut) cut.maxOut = length; return sendWith(length); };
        try {
            return await go(responseLength + extra);
        } catch (error) {
            // With JSON mode on, a refusal is taken as JSON mode's first (see requestWithJson).
            if (!extra || latest || useJson || sig.aborted || isAbort(error) || !lengthRefused(error)) throw error;
            console.warn(LOG, `Response length ${responseLength + extra} refused; retrying with ${responseLength}.`, error);
            return await go(responseLength);
        }
    };

    const request = async (msgs, { forceOff = false } = {}) => {
        if (profile) {
            const found = getChatCompletionProfiles().find((p) => p.id === profile);
            if (!found) throw new GenerationError('The chosen connection profile is missing or is not a Chat Completion profile. Choose another one in the extension\'s settings (or the Extension Framework\'s).');
            const openai = await getOpenAI();
            const overrides = portableOverrides(overridesFor(forceOff, openai.oai_settings ?? c.chatCompletionSettings));
            const extra = extraFor(forceOff, { source: c.CONNECT_API_MAP?.[found.api]?.source, model: found.model, overrides });
            const result = await withRetry(extra, (length) => c.ConnectionManagerRequestService.sendRequest(
                profile, msgs, length, { stream, signal: attempt.signal, extractData: true, includePreset: true }, { ...overrides, ...jsonFields() },
            ));
            return await consume(result, liveTrack(), reasoningReport, heartbeat, cap, cut);
        }
        if (c.mainApi === 'openai') {
            const openai = await getOpenAI();
            if (typeof openai.createGenerationParameters === 'function' && c.ChatCompletionService?.sendRequest) {
                const settings = openai.oai_settings ?? c.chatCompletionSettings;
                const model = openai.getChatCompletionModel?.(settings);
                const overrides = overridesFor(forceOff, settings);
                // The reasoning choice goes in through SillyTavern's own settings while it builds the
                // request, so SillyTavern turns it into what each provider expects (an effort such
                // as "max" or "min" is SillyTavern's word, not every provider's: sent as-is, some
                // refuse the request, e.g. with 422).
                const generate_data = await withChatSettings(settings, {
                    ...('reasoning_effort' in overrides ? { reasoning_effort: overrides.reasoning_effort } : {}),
                    ...('include_reasoning' in overrides ? { show_thoughts: overrides.include_reasoning } : {}),
                }, async () => (await openai.createGenerationParameters(settings, model, 'quiet', msgs)).generate_data);
                Object.assign(generate_data, jsonFields());
                generate_data.stream = stream;
                delete generate_data.n;
                const extra = extraFor(forceOff, { source: generate_data.chat_completion_source ?? settings.chat_completion_source, model, overrides });
                const result = await withRetry(extra, (length) => c.ChatCompletionService.sendRequest({ ...generate_data, max_tokens: length }, true, attempt.signal));
                return await consume(result, liveTrack(), reasoningReport, heartbeat, cap, cut);
            }
        }
        if (c.mainApi === 'textgenerationwebui' && stream) {
            const textgen = await getTextGen();
            if (typeof script.createRawPrompt === 'function' && typeof textgen.getTextGenGenerationData === 'function' && typeof textgen.generateTextGenWithStreaming === 'function') {
                try {
                    const prompt = script.createRawPrompt(msgs, 'textgenerationwebui', false, false, '', '');
                    const data = await textgen.getTextGenGenerationData(prompt, responseLength, false, false, null, 'quiet');
                    const result = await textgen.generateTextGenWithStreaming(data, attempt.signal);
                    if (cut) cut.maxOut = responseLength;
                    return await consume(result, liveTrack(), reasoningReport, heartbeat, cap, cut);
                } catch (error) {
                    if (latest || sig.aborted || isAbort(error)) throw error;
                    console.warn(LOG, 'Text Completion streaming failed; generating without streaming instead.', error);
                }
            }
        }
        attempt.streaming = false; // generateRaw doesn't stream: the time limit without streaming applies
        const raw = await c.generateRaw({ prompt: msgs, responseLength, ...(useJson && schema && c.mainApi === 'openai' ? { jsonSchema: schema } : {}) });
        if (sig.aborted) throw new DOMException('Stopped', 'AbortError');
        return await consume(raw, liveTrack(), reasoningReport, heartbeat);
    };

    /**
     * SillyTavern's own Chat Completion connection: the strict layout for providers that need
     * it, and once more in the strict layout when the provider refuses the request (400).
     */
    const mainChat = !profile && c.mainApi === 'openai';
    let strict = mainChat && (forceStrict || await needsStrictLayout());
    const requestLaidOut = async (msgs, o) => {
        if (!mainChat) return request(msgs, o);
        try {
            return await request(strict ? strictLayout(msgs) : msgs, o);
        } catch (error) {
            if (sig.aborted || latest || useJson || !isRequestRefused(error)) throw error;
            if (strict) throw refusedError(error, msgs);
            console.warn(LOG, 'The provider refused the request; trying again with a strict message layout.', error);
            strict = true;
            try {
                return await request(strictLayout(msgs), o);
            } catch (error2) {
                if (sig.aborted || latest || !isRequestRefused(error2)) throw error2;
                throw refusedError(error2, msgs);
            }
        }
    };

    /** A connection that refuses JSON mode: once more without it, remembered for next time. */
    const requestWithJson = async (msgs, o) => {
        if (reasoningCap > 0 && !o?.forceOff) cap = { tokens: Number(reasoningCap), used: Math.ceil(reasoningBase.length / 3.5), hit: false, stop: () => attempt.ac?.abort() };
        else cap = null;
        // The short-output cutoff, for this attempt's own reasoning and output room (not for short answers or the retry).
        const share = shortAnswer || o?.forceOff ? 0 : cutoffShare(ext);
        cut = share ? { share, maxOut: 0, checked: false, hit: false, stop: () => { cutHit = true; attempt.ac?.abort(); } } : null;
        try {
            return await requestLaidOut(msgs, o);
        } catch (error) {
            if (!useJson || sig.aborted || isAbort(error) || latest || error instanceof StallError) throw error;
            console.warn(LOG, 'JSON mode was refused; sending again without it.', error);
            useJson = false;
            setGlobal('jsonUnsupported', { ...(getGlobal('jsonUnsupported') ?? {}), [connectionKey()]: true });
            toast(ext, 'info', 'This connection doesn\'t support JSON mode, so the request was sent again without it (and will be from now on).');
            return requestLaidOut(msgs, o);
        }
    };

    /** One request, watched for stalls: retried once or stopped, as the user chose. */
    let stallRetried = false;
    const guarded = async (msgs, o) => {
        attemptReasoningOn = !o?.forceOff;
        for (;;) {
            try {
                return await watch(() => requestWithJson(msgs, o));
            } catch (error) {
                if (!(error instanceof StallError)) throw error;
                if (getGlobal('stallAction') !== 'stop' && !stallRetried) {
                    stallRetried = true;
                    console.warn(LOG, `${error.message} Trying once more.`);
                    toast(ext, 'warning', `${label ? `${label}: ` : ''}The AI stopped responding, so the request was sent again.`);
                    thinking.cancel();
                    onReasoning?.({ phase: 'retry', reason: 'stall' });
                    latest = '';
                    shown.push('');
                    continue;
                }
                throw error;
            }
        }
    };

    /** Whether a request this long still fits the Max context, with room for the answer. */
    const fits = (msgs) => {
        const max = getMaxContext();
        const prompt = msgs.reduce((n, m) => n + Math.ceil(String(m?.content ?? '').length / 3.5) + 4, 0);
        const room = responseLength + Math.max(0, Number(roomOverride ?? setting(ext, 'reasoningExtra')) || 0);
        return prompt + room + Math.max(200, Math.round(max * 0.03)) <= max;
    };

    try {
        if (sig.aborted) throw new DOMException('Stopped', 'AbortError');
        let { text, reasoning: thought } = continueFrom !== null && continueFrom !== undefined
            ? { text: '', reasoning: String(continueFrom) }
            : await guarded(messages);
        let allThought = joinThought('', thought);
        lastThought = allThought;
        // The model reasoned but gave no answer (usually it ran out of room while thinking).
        // First (Continue unfinished reasoning): ask it to carry on reasoning from where it
        // stopped, a set number of times. Not after a reasoning budget was used up on purpose.
        // Not after the short-output cutoff either: the reasoning had ended, it's the answer that lacked room.
        const continues = Math.max(0, Math.floor(Number(continuesOverride ?? setting(ext, 'reasoningContinues')) || 0));
        for (let n = 1; n <= continues && !stripReasoning(text) && allThought && !sig.aborted && !cap?.hit && !cutHit && !answerNowHit; n++) {
            const msgs = continueMessages(messages, allThought);
            if (!fits(msgs)) {
                console.info(LOG, 'The reasoning so far would no longer fit the Max context; not continuing it.');
                break;
            }
            console.info(LOG, `No answer after reasoning; asking the model to continue its reasoning (${n} of ${continues}).`);
            thinking.flush();
            onReasoning?.({ phase: 'continue', attempt: n, of: continues, text: allThought, words: wordCount(allThought) });
            latest = '';
            reasoningBase = allThought;
            ({ text, reasoning: thought } = await guarded(msgs));
            const added = String(thought ?? '').trim();
            allThought = joinThought(allThought, added);
            lastThought = allThought;
            if (!added) break; // nothing new: continuing again won't help
        }
        // Then (Retry after failed reasoning): ask again with reasoning off, giving it the
        // reasoning it already did.
        // (Answer now always ends here, whatever the retry setting: it was asked for.)
        if (!stripReasoning(text) && allThought && !sig.aborted && (cap?.hit || answerNowHit || (retryOverride ?? setting(ext, 'retryAfterReasoning')) !== false)) {
            if (!answerNowHit) {
                console.info(LOG, cutHit
                    ? 'Too little output room left after reasoning; asking for the answer without reasoning.'
                    : 'No answer after reasoning; asking again without reasoning.');
            }
            thinking.flush();
            onReasoning?.(answerNowHit ? { phase: 'retry', reason: 'answerNow' } : cutHit ? { phase: 'retry', reason: 'cutoff' } : { phase: 'retry' });
            latest = '';
            reasoningBase = allThought;
            ({ text, reasoning: thought } = await guarded(retryMessages(messages, allThought), { forceOff: true }));
            allThought = joinThought(allThought, thought);
            lastThought = allThought;
        }
        return { text: stripReasoning(text), aborted: false, reasoning: allThought };
    } catch (error) {
        if (sig.aborted || isAbort(error)) return { text: stripReasoning(latest), aborted: true, reasoning: lastThought };
        if (error instanceof StallError) {
            // Stopped for a stall: what had arrived is kept, as with Stop, and the error says why.
            const partial = stripReasoning(latest);
            if (!partial) throw error;
            toast(ext, 'error', `${label ? `${label}: ` : ''}${error.message} What had arrived is kept.`);
            return { text: partial, aborted: true, stalled: true, reasoning: lastThought };
        }
        throw error;
    } finally {
        shown.cancel();
        thinking.cancel();
        running.delete(id);
        setThinking(id, null);
        signal?.removeEventListener('abort', onAbort);
    }
}

/**
 * The same, in the format the picture workbench and UI Additions use: resolves to the text;
 * a stop throws an AbortError whose `partial` holds the text so far.
 */
export async function sendText(messages, { responseLength, ...o } = {}) {
    const { text, aborted } = await send(messages, { maxTokens: responseLength, ...o });
    if (aborted) {
        const error = new DOMException('Stopped', 'AbortError');
        error.partial = text;
        throw error;
    }
    return text;
}
