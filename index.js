/**
 * Extension Framework — shared functions, styles, UI and infrastructure for SillyTavern
 * extensions, so they look and behave the same.
 *
 * Installed once as its own extension. On load it registers on globalThis.STFramework and fires
 * 'stframework:ready' on document (detail: the framework). Extensions find it with loader.js
 * (copy that file into the extension; see README.md). If more than one copy is present, the
 * newest with the same major version wins, stylesheets included (decision D2).
 *
 * Modules are listed in the `framework` object below; docs/API.md describes each one.
 */
import { majorOf, newer, LOG } from './src/util.js';
import * as util from './src/util.js';
import * as dom from './src/dom.js';
import * as settings from './src/settings.js';
import * as settingsUi from './src/settings-ui.js';
import * as windows from './src/windows.js';
import * as dialogs from './src/dialogs.js';
import * as toastModule from './src/toast.js';
import { getOpenAI, ctx } from './st.js';
import * as errors from './src/errors.js';
import * as store from './src/store.js';
import * as chat from './src/chatdata.js';
import * as sendModule from './src/send.js';
import * as story from './src/story.js';
import { installChatRetry } from './src/chat-retry.js';
import * as hooks from './src/hooks.js';
import * as turns from './src/turns.js';
import * as services from './src/services.js';
import * as context from './src/context.js';
import * as tokens from './src/tokens.js';
import * as templates from './src/templates.js';
import * as gendialog from './src/gendialog.js';
import * as parse from './src/parse.js';
import * as tts from './src/tts.js';
import * as entry from './src/entry.js';
import * as undo from './src/undo.js';
import * as data from './src/data.js';
import * as files from './src/files.js';
import { picture, VERSION as PICTURE_VERSION } from './src/picture/index.js';

export const VERSION = '2.0.0';

/** Each module's own version (decision D1): a breaking change to one doesn't force the others. */
export const MODULES = Object.freeze({
    core: '2.0.0',
    ui: '1.4.0',
    generation: '1.9.0',
    context: '1.4.0',
    store: '1.0.0',
    tts: '1.0.0',
    picture: PICTURE_VERSION,
});

const STYLE_ID = 'stf-css';
const PICTURE_STYLE_ID = 'stf-picture-css';

function ensureLink(id, file, version) {
    const existing = document.getElementById(id);
    if (existing && !newer(version, existing.dataset.version ?? '0')) return;
    const link = existing ?? document.createElement('link');
    link.id = id;
    link.rel = 'stylesheet';
    link.href = new URL(file, import.meta.url).href;
    link.dataset.version = version;
    if (!existing) document.head.append(link);
}

/** Loads this copy's stylesheets, unless a newer copy's are already there. */
export function ensureStyles() {
    ensureLink(STYLE_ID, './framework.css', VERSION);
    ensureLink(PICTURE_STYLE_ID, './src/picture/picture.css', PICTURE_VERSION);
}

const framework = Object.freeze({
    VERSION,
    MODULES,
    ensureStyles,
    util,
    dom,
    settings: Object.freeze({ ...settings, ...settingsUi }),
    windows,
    dialogs,
    toast: toastModule,
    errors,
    store,
    chat,
    generation: Object.freeze({ ...sendModule, ...story }),
    hooks,
    turns,
    services,
    context,
    tokens,
    templates,
    generationDialog: gendialog.generationDialog,
    gendialog,
    parse,
    tts,
    entry,
    undo,
    data,
    files,
    picture,
    /**
     * Introduces an extension: its display name titles its toasts. Returns helpers bound to it.
     * @param {string} ext A stable id (e.g. the extension's settings key).
     * @param {{ displayName?: string }} [o]
     */
    register(ext, { displayName = ext } = {}) {
        toastModule.setDisplayName(ext, displayName);
        return Object.freeze({
            ext,
            notify: toastModule.notifier(ext),
            setting: (key) => settings.get(ext, key),
        });
    },
});

/* ------------------------------------------------------------- register -- */

function register() {
    const current = globalThis.STFramework;
    if (current && current !== framework && !(majorOf(current.VERSION) === majorOf(VERSION) && newer(VERSION, current.VERSION))) return false;
    globalThis.STFramework = framework;
    ensureStyles();
    document.dispatchEvent(new CustomEvent('stframework:ready', { detail: framework }));
    return true;
}

async function init() {
    settingsUi.buildFrameworkDrawer({ version: VERSION, modules: MODULES });
    installChatRetry();
    // Answer now, in the wand menu (UI Additions' wand tabs put it under Extensions).
    const addAnswerItem = () => entry.addWandItem({ id: 'stf_answer_now', label: 'Answer now', icon: 'fa-forward-fast', onClick: () => entry.answerNowAnywhere() });
    if (!addAnswerItem()) ctx().eventSource?.on?.(ctx().eventTypes?.APP_READY, addAnswerItem);
    if (!entry.isCommandTaken('answer-now')) {
        entry.registerCommand('Extension Framework', {
            name: 'answer-now',
            callback: async () => { entry.answerNowAnywhere(); return ''; },
            helpString: 'Answer now: stops the reasoning of whatever is thinking (a chat reply first) and asks for the answer from it.',
        });
    }
    entry.registerCommand('Extension Framework', {
        name: 'ext-undo',
        callback: async () => { await undo.undoLast(); return ''; },
        helpString: 'Undoes the most recent create or save of any extension that uses the Extension Framework.',
    });
}

if (register()) {
    const start = () => {
        void getOpenAI(); // so budgets can read the current model at once
        return init().catch((error) => console.error(LOG, 'Failed to initialise', error));
    };
    if (globalThis.jQuery) jQuery(start);
    else if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start, { once: true });
    else start();
    console.info(LOG, `Version ${VERSION} loaded.`);
}

export default framework;
