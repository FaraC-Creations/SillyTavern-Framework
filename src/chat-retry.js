/**
 * Continue unfinished reasoning and retry after failed reasoning, for ordinary chat messages
 * (Extension Framework → Reasoning → "Also for chat messages", off by default).
 *
 * When SillyTavern finishes a character's reply, swipe or continue that brought back thinking but
 * no text (and Stop wasn't pressed), the same character is asked again, with the prompt SillyTavern
 * sent for that reply (kept as it went out):
 * 1. Continue unfinished reasoning (0 = never): the thinking so far is added at the end with an
 *    instruction to carry on thinking and then write the reply, with the chat's own reasoning
 *    setting. New thinking is added to the message's reasoning block (SillyTavern's own, which
 *    follows its Auto-Expand setting).
 * 2. Retry after failed reasoning: the thinking is added with an instruction to write the reply
 *    from it, with reasoning off.
 * The answer fills the empty message (a continue's answer is added to the message).
 *
 * Short-output cutoff (with streaming): while SillyTavern streams the reply, the moment the thinking
 * ends and text starts, if less than the set share of the Response length is left for the text, the
 * stream is stopped through SillyTavern's own streaming step (so SillyTavern finishes the message as
 * usual, without its Stop event), the start of the text is dropped, and step 2 runs straight away.
 *
 * It runs inside SillyTavern's "message received" step, which SillyTavern waits for: in a group
 * with several members queued, the next member waits until this reply has its text (and sees it).
 * Extensions that act once the message is shown (TTS) get the text.
 *
 * Chat Completion only. One retry per reply (the cutoff included). Quiet requests and impersonation are left alone
 * (extension requests have their own retry).
 */
import { ctx, script } from '../st.js';
import { LOG } from './util.js';
import { getGlobal, get as setting } from './settings.js';
import { send, stripReasoning, inlineReasoning, needsStrictLayout, cutoffShare, cutoffReached, getUserResponseLength, setThinking } from './send.js';
import { addPromptHook } from './hooks.js';
import { toast } from './toast.js';
import { errorMessage, isAbort } from './errors.js';

const EXT = 'Extension Framework';
const SKIP_TYPES = new Set(['quiet', 'impersonate']);

let installed = false;
/**
 * The chat generation running now (one per group member): its type, whether Stop was pressed,
 * a continue's starting point, and the prompt it sent.
 */
let run = null;
/** A quiet generation (an extension's) is running: its prompt isn't the chat reply's. */
let quietRunning = false;
let retrying = false;

const enabled = () => getGlobal('chatReasoningRetry') === true;
const text = (m) => stripReasoning(String(m?.mes ?? '')).trim();
const thought = (m) => String(m?.extra?.reasoning ?? '');

function continueInstruction(name, thinking, isContinue) {
    const who = name || 'the character';
    return [
        `[Your ${isContinue ? 'continuation' : 'reply'} as ${who} stopped while you were still thinking, before any text. This is your thinking so far:`,
        thinking.trim(),
        `Carry on thinking from where it stops, without repeating it or starting over. Then ${isContinue ? `continue ${who}'s message from where it stops. Write only the continuation` : `write ${who}'s reply. Write only the reply`}.]`,
    ].join('\n\n');
}

function instruction(name, thinking, isContinue) {
    const who = name || 'the character';
    return [
        `[Your last ${isContinue ? 'continuation' : 'reply'} as ${who} came back with only your thinking and no text. This was your thinking:`,
        thinking.trim(),
        isContinue
            ? `Now continue ${who}'s message from where it stops, following that thinking. Write only the continuation, without thinking first.]`
            : `Now write ${who}'s reply, following that thinking. Write only the reply, without thinking first.]`,
    ].join('\n\n');
}

/** Shows the message's current text (and keeps the swipe in step). */
function showText(id, message, value) {
    message.mes = value;
    if (Array.isArray(message.swipes) && Number.isInteger(message.swipe_id)) message.swipes[message.swipe_id] = value;
    try {
        // A new message may not be drawn yet (SillyTavern draws it after this step): then it's drawn with the text.
        if (document.querySelector?.(`#chat .mes[mesid="${id}"]`) || typeof document.querySelector !== 'function') ctx().updateMessageBlock?.(id, message);
    } catch (error) { console.debug(LOG, 'Could not redraw the message', error); }
}

/** The prompt that was sent, without the empty reply (if it was in it). */
function sentPrompt(sent) {
    return sent.filter((m) => !(m?.role === 'assistant' && typeof m.content === 'string' && !m.content.trim()));
}

/** Shows the message's reasoning (SillyTavern's reasoning block), and keeps the swipe in step. */
function setReasoning(message, value) {
    message.extra = message.extra ?? {};
    message.extra.reasoning = value;
    const info = Array.isArray(message.swipe_info) && Number.isInteger(message.swipe_id) ? message.swipe_info[message.swipe_id] : null;
    if (info) info.extra = { ...(info.extra ?? {}), reasoning: value };
}

/** Sets the thinking time SillyTavern shows on the reasoning block ("Thought for …"), in ms. */
function setDuration(id, message, ms) {
    message.extra = message.extra ?? {};
    message.extra.reasoning_duration = ms;
    const info = Array.isArray(message.swipe_info) && Number.isInteger(message.swipe_id) ? message.swipe_info[message.swipe_id] : null;
    if (info) info.extra = { ...(info.extra ?? {}), reasoning_duration: ms };
    // Only the header's words change; the message isn't redrawn for it.
    const title = document.querySelector?.(`#chat .mes[mesid="${id}"] .mes_reasoning_header_title`);
    const m = globalThis.moment;
    if (title && typeof m?.duration === 'function') title.textContent = `Thought for ${m.duration(ms).humanize({ s: 50, ss: 3 })}`;
}

/**
 * While the framework asks for more of a chat reply: SillyTavern's Stop button stays shown (it
 * stops this request, D26), and the reply's thinking time keeps counting until the answer starts.
 * Returns { answerStarted(), done() }.
 */
function followReply(id, message) {
    const startMs = Number(message.extra?.reasoning_duration) || 0;
    const t0 = Date.now();
    let counting = true;
    // Only buttons this step showed are given back (in a group, SillyTavern may still be going).
    let shown = false;
    const showStop = () => {
        const stop = document.getElementById?.('mes_stop');
        if (stop && getComputedStyle(stop).display === 'none' && typeof script.deactivateSendButtons === 'function') {
            script.deactivateSendButtons();
            shown = true;
        }
    };
    showStop();
    const tick = () => {
        showStop();
        if (counting) setDuration(id, message, startMs + (Date.now() - t0));
    };
    const timer = setInterval(tick, 1000);
    return {
        answerStarted() {
            if (!counting) return;
            tick();
            counting = false;
        },
        done() {
            clearInterval(timer);
            if (counting) setDuration(id, message, startMs + (Date.now() - t0));
            counting = false;
            if (shown) script.activateSendButtons?.();
        },
    };
}

async function retry({ id, type, thinking, before, prompt, cutoff = false, answerNow = false }) {
    const message = ctx().chat?.[id];
    if (!message || message.is_user) return;
    const isContinue = type === 'continue';
    // After the cutoff (or Answer now) the thinking had ended: straight to the retry, no continues.
    if (answerNow) cutoff = true;
    // Chat replies use the framework defaults (they aren't any extension's).
    const continues = cutoff ? 0 : Math.max(0, Math.floor(Number(setting(null, 'reasoningContinues')) || 0));
    const retryOn = setting(null, 'retryAfterReasoning') !== false;
    if (!continues && !retryOn && !answerNow) return;
    retrying = true;
    toast(EXT, 'info', answerNow
        ? `Answering now: asking ${message.name || 'the character'} for the ${isContinue ? 'continuation' : 'reply'} from the thinking so far.`
        : cutoff
        ? `${message.name || 'The reply'}'s thinking left little room for the ${isContinue ? 'continuation' : 'reply'}; asking for it without reasoning.`
        : continues
            ? `${message.name || 'The reply'} stopped while thinking; asking it to carry on thinking.`
            : `${message.name || 'The reply'} came back with only thinking; asking for the ${isContinue ? 'continuation' : 'reply'} without reasoning.`);
    // The message's reasoning before this generation's thinking (a continue's earlier thinking).
    // (The sender's reports start with this generation's thinking, trimmed; what came before is kept as it was.)
    const all = thought(message);
    const at = all.lastIndexOf(thinking.trim());
    const prefix = at > 0 ? all.slice(0, at) : '';
    const shownReasoning = (t) => (t ? prefix + t : all);
    let rframe = 0;
    let latestReasoning = '';
    const follow = followReply(id, message);
    const onReasoning = (r) => {
        // The reasoning-off retry isn't thinking: the clock stops there.
        if (r?.phase === 'retry' || r?.phase === 'writing') follow.answerStarted();
        if (r?.phase === 'continue') toast(EXT, 'info', `Continuing ${message.name || 'the reply'}'s thinking (${r.attempt} of ${r.of})…`);
        else if (r?.phase === 'retry' && r.reason !== 'stall' && continues) toast(EXT, 'info', `Still no ${isContinue ? 'continuation' : 'reply'}; asking for it without reasoning.`);
        if (r?.phase !== 'thinking' || !r.text) return;
        latestReasoning = r.text;
        if (rframe) return;
        rframe = requestAnimationFrame(() => {
            rframe = 0;
            setReasoning(message, shownReasoning(latestReasoning));
            showText(id, message, message.mes);
        });
    };
    const base = isContinue ? before : '';
    const joiner = isContinue && base && !/\s$/.test(base) ? ' ' : '';
    let frame = 0;
    const onUpdate = (partial) => {
        if (frame) return;
        frame = requestAnimationFrame(() => {
            frame = 0;
            const clean = stripReasoning(partial);
            if (clean) { follow.answerStarted(); showText(id, message, base + joiner + clean); }
        });
    };
    try {
        const strict = await needsStrictLayout();
        // The reply's prompt as sent; continues and the retry each add their own instruction.
        const result = await send(sentPrompt(prompt), {
            ext: EXT, reasoning: 'chat', strict, inChat: true, label: 'Reply after thinking', profileId: '', onUpdate, onReasoning,
            continueFrom: thinking,
            continues,
            retry: answerNow ? true : null,
            continueMessages: (msgs, t) => [...msgs, { role: 'system', content: continueInstruction(message.name, t, isContinue) }],
            retryMessages: (msgs, t) => [...msgs, { role: 'system', content: instruction(message.name, t, isContinue) }],
        });
        if (frame) { cancelAnimationFrame(frame); frame = 0; }
        if (rframe) { cancelAnimationFrame(rframe); rframe = 0; }
        if (result.reasoning) setReasoning(message, shownReasoning(result.reasoning));
        const answer = stripReasoning(result.text).trim();
        showText(id, message, answer ? base + joiner + answer : base);
        if (!answer && !result.aborted) toast(EXT, 'warning', 'Still no text after that. Swipe or regenerate to try again.');
        // SillyTavern saves the chat and shows the message once this step is done.
    } catch (error) {
        if (frame) cancelAnimationFrame(frame);
        if (rframe) cancelAnimationFrame(rframe);
        if (latestReasoning) setReasoning(message, shownReasoning(latestReasoning));
        showText(id, message, base);
        if (isAbort(error)) return;
        console.error(LOG, 'Retry after thinking failed', error);
        toast(EXT, 'error', `The reply couldn't be asked for again: ${errorMessage(error)}`);
    } finally {
        follow.done();
        retrying = false;
    }
}

/** Installed once, by the framework copy in use. */
export function installChatRetry() {
    if (installed) return;
    const c = ctx();
    const { eventSource, eventTypes } = c;
    if (!eventSource || !eventTypes) return;
    installed = true;

    // Last of all prompt hooks: keeps the chat reply's prompt as it goes out.
    addPromptHook({
        ext: EXT,
        priority: 1e9,
        fn: (api, data) => {
            // The latest one: in a group, each member's prompt replaces the one before.
            if (api.dryRun || quietRunning || retrying || !run) return;
            try { run.prompt = structuredClone(data.chat); } catch { run.prompt = data.chat.map((m) => ({ ...m })); }
        },
    });

    eventSource.on(eventTypes.GENERATION_STARTED, (type, _params, dryRun) => {
        if (dryRun || retrying) return;
        const kind = String(type ?? 'normal');
        if (kind === 'quiet') { quietRunning = true; return; }
        quietRunning = false;
        stopWatching();
        const chat = ctx().chat ?? [];
        const last = chat[chat.length - 1];
        run = {
            type: kind,
            stopped: false,
            prompt: null,
            // A continue adds to the last message: remember it, to tell whether anything was added.
            before: kind === 'continue' && last ? { mes: String(last.mes ?? ''), reasoning: thought(last) } : null,
            // Short-output cutoff: checked once, when the text starts; set when it stopped the reply.
            cutChecked: false,
            cut: null,
            streamed: '',
        };
        if (!SKIP_TYPES.has(kind) && ctx().mainApi === 'openai') startWatching();
    });

    // Answer now for chat replies: while SillyTavern streams a reply that is still thinking, it is
    // listed as thinking; answering stops the stream through SillyTavern's own streaming step and
    // asks for the reply from the thinking (see "message received" below). Works whether or not
    // "Also for chat messages" is on: it is only ever done when asked for.
    let watchTimer = null;
    const replyThinking = () => {
        if (!run || run.stopped || run.cut || retrying || !run.prompt) return '';
        let full = run.streamed;
        if (run.before?.mes && full.startsWith(run.before.mes)) full = full.slice(run.before.mes.length);
        if (stripReasoning(full).trim()) return ''; // the text has started
        let t = String(script.streamingProcessor?.reasoningHandler?.reasoning ?? '') || inlineReasoning(full);
        if (run.before?.reasoning && t.startsWith(run.before.reasoning)) t = t.slice(run.before.reasoning.length);
        return t.trim() ? t : '';
    };
    const answerReply = () => {
        const proc = script.streamingProcessor;
        const t = replyThinking();
        if (!t || typeof proc?.onStopStreaming !== 'function') return false;
        run.cut = { thinking: t, answerNow: true };
        setThinking('chat-reply', null);
        console.info(LOG, 'Answer now: stopping the reply\'s thinking to ask for its text from it.');
        proc.onStopStreaming();
        return true;
    };
    const check = () => {
        if (replyThinking()) setThinking('chat-reply', { ext: 'SillyTavern', label: 'Chat reply', inChat: true, answer: answerReply });
        else setThinking('chat-reply', null);
    };
    function startWatching() {
        stopWatching();
        watchTimer = setInterval(check, 300);
    }
    function stopWatching() {
        clearInterval(watchTimer);
        watchTimer = null;
        setThinking('chat-reply', null);
    }

    // Short-output cutoff, while SillyTavern streams the reply (each update carries the text so far).
    if (eventTypes.STREAM_TOKEN_RECEIVED) eventSource.on(eventTypes.STREAM_TOKEN_RECEIVED, (streamed) => {
        if (run && !retrying) { run.streamed = String(streamed ?? ''); check(); }
        if (!enabled() || retrying || quietRunning || !run || !run.prompt || run.cutChecked || run.stopped || SKIP_TYPES.has(run.type)) return;
        if (ctx().mainApi !== 'openai') return;
        const share = cutoffShare();
        if (!share) return;
        let full = String(streamed ?? '');
        // A continue's stream may hold the message it continues: only the new part counts.
        if (run.before?.mes && full.startsWith(run.before.mes)) full = full.slice(run.before.mes.length);
        if (!stripReasoning(full).trim()) return; // still thinking (unfinished thinking is for the continues)
        run.cutChecked = true;
        const proc = script.streamingProcessor;
        let thinking = String(proc?.reasoningHandler?.reasoning ?? '') || inlineReasoning(full);
        if (run.before?.reasoning && thinking.startsWith(run.before.reasoning)) thinking = thinking.slice(run.before.reasoning.length);
        if (!cutoffReached(thinking, getUserResponseLength(), share)) return;
        if (typeof proc?.onStopStreaming !== 'function') {
            console.warn(LOG, 'Short-output cutoff: SillyTavern\'s streaming step is not reachable, so the reply was not stopped.');
            return;
        }
        console.info(LOG, 'Too little room left after the reply\'s thinking; stopping it to ask for the text without reasoning.');
        run.cut = { thinking };
        // SillyTavern's streaming step stops and then finishes the message as usual ("message received" follows).
        proc.onStopStreaming();
    });
    eventSource.on(eventTypes.GENERATION_STOPPED, () => {
        if (run) run.stopped = true;
        stopWatching();
    });
    eventSource.on(eventTypes.GENERATION_ENDED, () => {
        quietRunning = false;
        stopWatching();
    });
    eventSource.on(eventTypes.CHAT_CHANGED, () => {
        run = null;
        quietRunning = false;
        stopWatching();
    });

    // SillyTavern waits for this step before drawing the message (and before a group's next member).
    const onReceived = async (id, type) => {
        stopWatching();
        if (retrying || !run || run.stopped || !run.prompt) return;
        // Answer now acts whatever "Also for chat messages" says; everything else needs it on.
        if (!enabled() && !run.cut?.answerNow) return;
        if (ctx().mainApi !== 'openai') return;
        const kind = String(type ?? run.type ?? 'normal');
        if (SKIP_TYPES.has(kind)) return;
        const message = ctx().chat?.[id];
        if (!message || message.is_user || message.is_system) return;
        let thinking = '';
        let before = '';
        if (run.cut) {
            // Stopped by the short-output cutoff: drop the start of the text, then the retry.
            const cut = run.cut;
            run.cut = null;
            before = kind === 'continue' ? (run.before?.mes ?? '') : '';
            const all = thought(message);
            thinking = kind === 'continue' && run.before && all.startsWith(run.before.reasoning) ? all.slice(run.before.reasoning.length) : all;
            if (!thinking.trim()) {
                thinking = cut.thinking;
                setReasoning(message, (run.before?.reasoning ?? '') + cut.thinking);
            }
            showText(id, message, before);
            const job = { id, type: kind, thinking, before, prompt: run.prompt, cutoff: true, answerNow: !!cut.answerNow };
            run.prompt = null;
            await retry(job);
            return;
        }
        if (kind === 'continue') {
            // Nothing added to the text, but new thinking (SillyTavern appends it to the old).
            if (!run.before || String(message.mes ?? '') !== run.before.mes) return;
            const all = thought(message);
            thinking = all.startsWith(run.before.reasoning) ? all.slice(run.before.reasoning.length) : all;
            before = run.before.mes;
        } else {
            if (text(message)) return;
            thinking = thought(message);
        }
        if (!thinking.trim()) return;
        const job = { id, type: kind, thinking, before, prompt: run.prompt };
        run.prompt = null; // one retry per reply; a group's next member sends its own prompt
        await retry(job);
    };
    eventSource.on(eventTypes.MESSAGE_RECEIVED, onReceived);
    // First, so other extensions acting on the new message see its text.
    try { eventSource.makeFirst?.(eventTypes.MESSAGE_RECEIVED, onReceived); } catch { /* order stays */ }
}
