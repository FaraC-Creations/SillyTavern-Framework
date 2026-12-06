/**
 * Read aloud (decisions D38, D39).
 *
 * Text is spoken with SillyTavern's TTS extension's own /speak command, so the user's provider,
 * voice map and text filters apply. Audio plays through the TTS extension's <audio id="tts_audio">;
 * the framework only observes and controls that element.
 *
 * Players: a full player (the TTS Player Bar) registers with registerPlayer(). While one is
 * registered, it shows playback and the small inline strip that windows include stays hidden.
 * Without one, the strip shows while something is being read.
 *
 * Each read announces itself with a 'stframework:tts-speak' event on document
 * (detail: { id, ext, source, text }), so a player can label the clip by where it came from and
 * keep auto-advance within chat clips (D39).
 */
import { ctx } from '../st.js';
import { LOG } from './util.js';
import { el, button } from './dom.js';
import { toast } from './toast.js';
import { errorMessage } from './errors.js';
import { deviceValue, setDeviceValue } from './settings.js';

export const DEFAULT_VOICE = '[Default Voice]';
const SILENCE = '/sounds/silence.mp3';
const PENDING_GRACE_MS = 3000;
const PENDING_TIMEOUT_MS = 180000;

const state = {
    audio: null,
    currentId: null,
    current: null, // { id, ext, source }
    pending: false,
    pendingSince: 0,
    userPaused: false,
    seeking: false,
};
const listeners = new Set();
let pollTimer = null;
let idCounter = 0;
let fullPlayer = null;

/** A full player (e.g. the TTS Player Bar) takes over showing playback. */
export function registerPlayer(player) {
    fullPlayer = player ?? null;
    notify();
}

export const hasFullPlayer = () => !!fullPlayer;

function ttsSettings() {
    return ctx().extensionSettings?.tts;
}

/** Voice names in the current provider's voice map. */
export function voiceNames() {
    const tts = ttsSettings();
    const map = tts?.[tts?.currentProvider]?.voiceMap;
    if (!map) return [];
    if (typeof map === 'string') return map.split(',').map((x) => x.split(':')[0]?.trim()).filter(Boolean);
    return Object.keys(map);
}

/** The voice to use: the preferred name if it's in the voice map, else [Default Voice]. */
export function resolveVoice(preferred) {
    const names = voiceNames();
    if (preferred && names.includes(preferred)) return preferred;
    return DEFAULT_VOICE;
}

function hasClip() {
    const a = state.audio;
    if (!a) return false;
    const src = a.getAttribute('src');
    return !!src && !src.endsWith(SILENCE) && !a.error;
}

function ttsBusy() {
    return !!document.getElementById('tts_media_control')?.classList.contains('fa-stop-circle');
}

function notify() {
    for (const fn of [...listeners]) fn();
}

function attachAudio() {
    if (state.audio) return state.audio;
    const audio = document.getElementById('tts_audio');
    if (!(audio instanceof HTMLAudioElement)) return null;
    state.audio = audio;
    audio.addEventListener('loadstart', () => {
        if (hasClip() && state.currentId !== null) {
            state.pending = false;
            state.userPaused = false;
        }
        notify();
    });
    audio.addEventListener('play', () => {
        // The TTS extension restarts clips on 'canplay' (e.g. after a seek); respect a pause made here.
        if (state.userPaused && state.currentId !== null) audio.pause();
        notify();
    });
    // Restore this device's volume, unless something else (such as a player bar) already set one.
    if (audio.volume === 1 && !audio.muted) {
        const v = deviceValue('ttsVolume');
        const m = deviceValue('ttsMuted');
        if (Number.isFinite(v)) audio.volume = Math.min(1, Math.max(0, v));
        if (typeof m === 'boolean') audio.muted = m;
    }
    for (const type of ['pause', 'ended', 'emptied', 'loadedmetadata', 'durationchange', 'timeupdate', 'error', 'volumechange']) {
        audio.addEventListener(type, notify);
    }
    return audio;
}

function poll() {
    if (state.currentId === null) {
        clearInterval(pollTimer);
        pollTimer = null;
        return;
    }
    const elapsed = Date.now() - state.pendingSince;
    if (state.pending) {
        if (elapsed > PENDING_TIMEOUT_MS || (elapsed > PENDING_GRACE_MS && !ttsBusy() && !hasClip())) {
            state.pending = false;
            state.currentId = null;
            state.current = null;
        }
    } else if (!state.userPaused && !ttsBusy() && (!hasClip() || state.audio?.ended || state.audio?.paused)) {
        state.currentId = null;
        state.current = null;
    }
    notify();
}

/** Whether something (or this id) is being read by the framework. */
export function isReading(id = null) {
    if (state.currentId === null) return false;
    return id === null || state.currentId === id;
}

/** What is being read: { id, ext, source } or null. */
export const nowReading = () => state.current;

/**
 * Reads text aloud.
 * @param {string} text
 * @param {{ ext: string, voice?: string|null, id?: string|null, source?: string }} o
 *   voice: a voice-map name (e.g. the character's); source: where the text comes from, for players
 *   ('generator', 'chat', …).
 */
export async function speak(text, { ext, voice = null, id = null, source = 'extension' } = {}) {
    const clean = String(text ?? '').trim();
    if (!clean) {
        toast(ext, 'info', 'There is no text to read.');
        return;
    }
    if (!ttsSettings()?.enabled) {
        toast(ext, 'warning', 'Turn on Text-to-Speech first: Extensions → TTS → Enabled, and choose a provider.', { title: 'Read aloud' });
        return;
    }
    const command = ctx().SlashCommandParser?.commands?.speak;
    if (typeof command?.callback !== 'function') {
        toast(ext, 'warning', 'SillyTavern\'s TTS extension isn\'t loaded, so text can\'t be read aloud.', { title: 'Read aloud' });
        return;
    }
    attachAudio();
    state.currentId = id ?? `stf-tts-${++idCounter}`;
    state.current = { id: state.currentId, ext, source };
    state.pending = true;
    state.pendingSince = Date.now();
    state.userPaused = false;
    notify();
    document.dispatchEvent(new CustomEvent('stframework:tts-speak', { detail: { id: state.currentId, ext, source, text: clean } }));
    if (!pollTimer) pollTimer = setInterval(poll, 500);
    try {
        await command.callback({ voice: resolveVoice(voice) }, clean);
    } catch (error) {
        console.error(LOG, 'Read aloud failed', error);
        toast(ext, 'error', `Read aloud failed: ${errorMessage(error)}`);
        state.pending = false;
        state.currentId = null;
        state.current = null;
        notify();
    }
}

/** Stops reading (and the TTS extension's queue). */
export function stop() {
    const audio = attachAudio();
    if (ttsBusy()) document.getElementById('ttsExtensionMenuItem')?.click();
    else if (audio) audio.pause();
    state.pending = false;
    state.userPaused = false;
    state.currentId = null;
    state.current = null;
    notify();
}

function togglePause() {
    const audio = attachAudio();
    if (!audio || !hasClip()) return;
    if (audio.paused || audio.ended) {
        state.userPaused = false;
        audio.play().catch(() => { });
    } else {
        state.userPaused = true;
        audio.pause();
    }
    notify();
}

function setVolume(value) {
    const audio = attachAudio();
    if (!audio) return;
    const v = Math.min(1, Math.max(0, Number(value) || 0));
    audio.volume = v;
    audio.muted = v === 0;
    setDeviceValue('ttsVolume', v);
    setDeviceValue('ttsMuted', audio.muted);
}

function toggleMute() {
    const audio = attachAudio();
    if (!audio) return;
    if (audio.muted || audio.volume === 0) {
        audio.muted = false;
        if (audio.volume === 0) audio.volume = deviceValue('ttsVolume', 1) > 0 ? deviceValue('ttsVolume', 1) : 1;
    } else {
        audio.muted = true;
    }
    setDeviceValue('ttsMuted', audio.muted);
    if (audio.volume > 0) setDeviceValue('ttsVolume', audio.volume);
}

function formatTime(seconds) {
    if (!Number.isFinite(seconds) || seconds < 0) return '--:--';
    return `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`;
}

/**
 * A compact player strip for a window. It shows only while the framework is reading something
 * aloud, and only when no full player (the TTS Player Bar) is registered.
 */
export function createPlayer() {
    const playIcon = el('i', { class: 'fa-solid fa-play', attrs: { 'aria-hidden': 'true' } });
    const play = el('button', { type: 'button', class: 'menu_button stf-btn stf-btn--icon stf-player-play', attrs: { 'aria-label': 'Play' } }, [playIcon]);
    const current = el('span', { class: 'stf-player-time', text: '0:00' });
    const seek = el('input', { type: 'range', class: 'stf-player-seek', min: 0, max: 0, step: 'any', value: 0, attrs: { 'aria-label': 'Seek' } });
    const duration = el('span', { class: 'stf-player-time', text: '--:--' });
    const stopButton = button('Stop reading', { icon: 'fa-stop', iconOnly: true, onClick: stop });
    const muteIcon = el('i', { class: 'fa-solid fa-volume-high', attrs: { 'aria-hidden': 'true' } });
    const mute = el('button', { type: 'button', class: 'menu_button stf-btn stf-btn--icon stf-player-mute', attrs: { 'aria-label': 'Mute' } }, [muteIcon]);
    const volume = el('input', { type: 'range', class: 'stf-player-volume', min: 0, max: 1, step: 0.01, value: 1, attrs: { 'aria-label': 'Volume' } });
    mute.addEventListener('click', toggleMute);
    volume.addEventListener('input', () => setVolume(volume.value));
    const label = el('span', { class: 'stf-player-label', text: 'Reading aloud' });
    const bar = el('div', { class: 'stf-player', hidden: true, attrs: { role: 'group', 'aria-label': 'Read aloud player' } }, [
        el('i', { class: 'fa-solid fa-volume-high stf-player-icon', attrs: { 'aria-hidden': 'true' } }),
        label, play, current, seek, duration,
        el('span', { class: 'stf-player-volume-group' }, [mute, volume]),
        stopButton,
    ]);

    play.addEventListener('click', togglePause);
    seek.addEventListener('input', () => {
        state.seeking = true;
        current.textContent = formatTime(Number(seek.value));
        if (state.audio && hasClip() && Number.isFinite(state.audio.duration)) state.audio.currentTime = Number(seek.value);
    });
    seek.addEventListener('change', () => { state.seeking = false; });

    const update = () => {
        if (bar.isConnected) bar.dataset.mounted = '1';
        else if (bar.dataset.mounted) {
            listeners.delete(update);
            return;
        }
        const active = state.currentId !== null && !fullPlayer;
        bar.hidden = !active;
        if (!active) return;
        const audio = state.audio;
        const clip = hasClip();
        if (state.pending) {
            playIcon.className = 'fa-solid fa-spinner fa-spin';
            play.disabled = true;
            play.setAttribute('aria-label', 'Generating audio');
            label.textContent = 'Generating audio…';
        } else {
            const playing = clip && audio && !audio.paused && !audio.ended;
            playIcon.className = playing ? 'fa-solid fa-pause' : 'fa-solid fa-play';
            play.disabled = !clip;
            play.setAttribute('aria-label', playing ? 'Pause' : 'Play');
            label.textContent = playing ? 'Reading aloud' : 'Paused';
        }
        const seekable = clip && audio && Number.isFinite(audio.duration) && audio.duration > 0;
        seek.disabled = !seekable;
        seek.max = seekable ? String(audio.duration) : '0';
        if (!state.seeking) seek.value = String(seekable ? audio.currentTime : 0);
        current.textContent = formatTime(Number(seek.value));
        duration.textContent = seekable ? formatTime(audio.duration) : '--:--';
        if (audio) {
            const level = audio.muted ? 0 : audio.volume;
            if (document.activeElement !== volume) volume.value = String(level);
            volume.style.setProperty('--stf-fill', `${Math.round(level * 100)}%`);
            muteIcon.className = `fa-solid ${level === 0 ? 'fa-volume-xmark' : level < 0.5 ? 'fa-volume-low' : 'fa-volume-high'}`;
            mute.setAttribute('aria-label', audio.muted ? 'Unmute' : 'Mute');
            mute.title = audio.muted ? 'Unmute' : 'Mute';
        }
    };
    listeners.add(update);
    update();
    return bar;
}

/**
 * A "Read aloud" button for a text; it turns into Stop while that text is being read.
 * @param {()=>string} getText
 * @param {{ ext: string, voice?: ()=>string|null, label?: string, source?: string }} o
 */
export function readAloudButton(getText, { ext, voice = () => null, label = 'Read aloud', source = 'extension' } = {}) {
    const id = `stf-read-${++idCounter}`;
    const b = button(label, { icon: 'fa-volume-high', onClick: () => {
        if (isReading(id)) stop();
        else void speak(getText(), { ext, voice: voice(), id, source });
    } });
    b.classList.add('stf-read-aloud');
    const iconEl = b.querySelector('i');
    const text = b.querySelector('span');
    const update = () => {
        if (b.isConnected) b.dataset.mounted = '1';
        else if (b.dataset.mounted) {
            listeners.delete(update);
            return;
        }
        const reading = isReading(id);
        iconEl.className = `fa-solid ${reading ? 'fa-stop' : 'fa-volume-high'}`;
        text.textContent = reading ? 'Stop reading' : label;
        b.setAttribute('aria-pressed', String(reading));
    };
    listeners.add(update);
    update();
    return b;
}
