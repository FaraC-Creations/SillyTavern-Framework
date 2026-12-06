/**
 * Pictures: the framework's picture module (image prompts, drawing, and the picture workbench).
 * See DESIGN.md for the behaviour every picture window keeps.
 */
import * as core from './core.js';
import { createWorkbench } from './workbench.js';

/** This module's own version. */
export const VERSION = '3.3.0';

export const picture = Object.freeze({ ...core, createWorkbench, VERSION });
