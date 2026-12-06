/**
 * The one place the framework imports SillyTavern's core modules.
 * Namespace imports on purpose: a missing export gives undefined instead of stopping the
 * framework from loading. Paths are relative to /scripts/extensions/third-party/<this folder>/.
 */
import * as script from '../../../../script.js';
import * as worldInfo from '../../../world-info.js';
import * as powerUser from '../../../power-user.js';
import * as personas from '../../../personas.js';

export { script, worldInfo, powerUser, personas };

/** The current persona's avatar id (its key in power_user.personas), or null. */
export const personaId = () => personas.user_avatar ?? ctx().userAvatar ?? null;

export const ctx = () => SillyTavern.getContext();

const lazy = (path, label) => {
    let mod = null;
    const load = async () => {
        if (mod) return mod;
        try {
            mod = await import(path);
        } catch (error) {
            console.warn(`[Extension Framework] Could not load ${label}`, error);
            mod = {};
        }
        return mod;
    };
    /** The module if it has been loaded already, else null (for code that can't wait). */
    load.loaded = () => mod;
    return load;
};

/** Loaded only when needed, so a changed export can't stop the framework loading. */
export const getOpenAI = lazy('../../../openai.js', 'openai.js');
export const getTextGen = lazy('../../../textgen-settings.js', 'textgen-settings.js');
