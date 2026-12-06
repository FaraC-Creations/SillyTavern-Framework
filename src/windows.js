/**
 * Movable, resizable windows (decisions D11–D13).
 *
 * - Move: a window with a top bar moves by its top bar, and has no grip. Only a window without
 *   a top bar gets a small grip at the top right. Arrow keys on the top bar (or its key target)
 *   or on the grip move it; Shift for bigger steps.
 *   Home or a double-click puts it back.
 * - Resize: the grip in the bottom-right corner (resize: 'small' for compact panels, false for none;
 *   resizeWhen decides when it shows). Arrow keys resize; Home or a double-click resets the size.
 * - Position and size are remembered per extension and window kind, on this device, and kept on screen.
 * - Works for SillyTavern popups (<dialog>) and for non-modal floating panels (panel: true),
 *   which also come to the front when clicked.
 *
 * SillyTavern sizes popups with stylesheet rules (some !important), so values are set as
 * inline !important styles.
 */
import { windowGeometry, setWindowGeometry, onSettingsChanged } from './settings.js';
import { el } from './dom.js';

const MIN_W = 280;
const MIN_H = 180;
const EDGE = 8;
const STEP = 20;
const BIG_STEP = 80;
const DOUBLE_CLICK_MS = 400;
const POS_PROPS = ['position', 'inset', 'margin', 'left', 'top', 'right', 'bottom'];
const SIZE_PROPS = ['box-sizing', 'width', 'height', 'min-width', 'min-height', 'max-width', 'max-height'];

const vp = () => ({ w: window.innerWidth, h: window.innerHeight });
const set = (node, prop, value) => node.style.setProperty(prop, value, 'important');

/** Sets the size (border-box px), clamped to the screen. height null: the height follows the content. */
function setSize(node, width, height, min) {
    const v = vp();
    const w = Math.round(Math.max(Math.min(min.w, v.w - EDGE * 2), Math.min(width, v.w - EDGE * 2)));
    const h = height === null ? null : Math.round(Math.max(Math.min(min.h, v.h - EDGE * 2), Math.min(height, v.h - EDGE * 2)));
    set(node, 'box-sizing', 'border-box');
    set(node, 'width', `${w}px`);
    set(node, 'min-width', '0');
    set(node, 'max-width', 'none');
    if (h !== null) {
        set(node, 'height', `${h}px`);
        set(node, 'min-height', '0');
        set(node, 'max-height', 'none');
    }
    node.classList.add('stf-sized');
    return { w, h };
}

/** Pins the top-left corner, clamped so the whole window stays on screen. */
function setPos(node, left, top, size = null) {
    const v = vp();
    // size: the window's size measured once per drag, so moving doesn't force a layout each time.
    const w = size?.w ?? node.offsetWidth;
    const h = size?.h ?? node.offsetHeight;
    const x = Math.round(Math.min(Math.max(EDGE, left), Math.max(EDGE, v.w - w - EDGE)));
    const y = Math.round(Math.min(Math.max(EDGE, top), Math.max(EDGE, v.h - h - EDGE)));
    set(node, 'position', 'fixed');
    set(node, 'inset', 'auto');
    set(node, 'margin', '0');
    set(node, 'left', `${x}px`);
    set(node, 'top', `${y}px`);
    node.classList.add('stf-placed');
    return { x, y };
}

function clearPos(node) {
    for (const p of POS_PROPS) node.style.removeProperty(p);
    node.classList.remove('stf-placed');
}

function clearSize(node) {
    for (const p of SIZE_PROPS) node.style.removeProperty(p);
    node.classList.remove('stf-sized');
}

/** Keeps a window inside the screen after its size or the screen changes. */
export function keepOnScreen(node) {
    // A hidden window (e.g. a panel in a chat it doesn't belong to) measures as 0×0 at 0,0:
    // leave it where it is, or it would shrink into the corner.
    if (!node?.isConnected || !node.getClientRects().length) return;
    const min = node._stfMin ?? { w: MIN_W, h: MIN_H };
    // A collapsed panel has no set height; keep it that way.
    if (node.classList.contains('stf-sized')) setSize(node, node.offsetWidth, node.style.getPropertyValue('height') ? node.offsetHeight : null, min);
    if (node.classList.contains('stf-placed')) {
        const rect = node.getBoundingClientRect();
        setPos(node, rect.left, rect.top);
    }
}

const moveKeys = (step) => ({ ArrowRight: [step, 0], ArrowLeft: [-step, 0], ArrowDown: [0, step], ArrowUp: [0, -step] });

/** Pointer and keyboard handling for a grip or drag area. */
function wireGrip(grip, { onStart, onMove, onEnd, onKey, onReset, ignore = null, area = false }) {
    let active = null;
    let dragged = false;
    let lastDown = 0;
    grip.addEventListener('pointerdown', (event) => {
        if (event.button !== 0) return;
        if (ignore && ignore(event)) return;
        event.preventDefault();
        if (!area) event.stopPropagation();
        dragged = false;
        const now = Date.now();
        if (now - lastDown < DOUBLE_CLICK_MS) {
            lastDown = 0;
            active = null;
            onReset();
            return;
        }
        lastDown = now;
        active = { x: event.clientX, y: event.clientY, moved: false, state: onStart() };
        grip.setPointerCapture?.(event.pointerId);
    });
    // Moves are applied at most once a frame (pointers can report far more often).
    let frame = 0;
    let latest = null;
    const flush = () => {
        frame = 0;
        if (active && latest) onMove(active.state, latest.dx, latest.dy);
        latest = null;
    };
    grip.addEventListener('pointermove', (event) => {
        if (!active) return;
        const dx = event.clientX - active.x;
        const dy = event.clientY - active.y;
        if (!active.moved && Math.abs(dx) < 3 && Math.abs(dy) < 3) return;
        active.moved = true;
        dragged = true;
        lastDown = 0;
        latest = { dx, dy };
        if (!frame) frame = requestAnimationFrame(flush);
    });
    const end = (event) => {
        if (!active) return;
        if (grip.hasPointerCapture?.(event.pointerId)) grip.releasePointerCapture(event.pointerId);
        if (frame) { cancelAnimationFrame(frame); flush(); }
        if (active.moved) onEnd(active.state);
        active = null;
    };
    grip.addEventListener('pointerup', end);
    grip.addEventListener('pointercancel', end);
    // A grip button swallows its clicks. A drag area (a header) lets clicks through to what's in
    // it and to the window's own handlers, except the click that ends a drag.
    grip.addEventListener('click', (event) => {
        if (!area || dragged) event.stopPropagation();
        dragged = false;
    }, true);
    if (onKey) wireKeys(grip, onKey, onReset);
}

function wireKeys(target, onKey, onReset) {
    target.addEventListener('keydown', (event) => {
        if (event.target !== target) return; // fields inside a header keep their keys
        if (event.key === 'Home') {
            event.preventDefault();
            event.stopPropagation();
            onReset();
            return;
        }
        const d = moveKeys(event.shiftKey ? BIG_STEP : STEP)[event.key];
        if (!d) return;
        event.preventDefault();
        event.stopPropagation();
        onKey(d[0], d[1]);
    });
}

let topZ = 3000;
/** Brings a floating panel above the other panels. */
export function bringToFront(node) {
    topZ += 1;
    node.style.zIndex = String(topZ);
}

/** Clicks on these never start a drag (SillyTavern's .menu_button divs, and anything marked .stf-no-drag). */
const interactive = 'button, input, select, textarea, a, label, [role="button"], [contenteditable="true"], .menu_button, .stf-no-drag';

/**
 * Adds move and resize controls to a window.
 * @param {HTMLElement} node A popup's <dialog>, or a floating panel.
 * @param {object} o
 * @param {string} o.ext The extension (geometry is kept per extension).
 * @param {string} o.kind The kind of window, e.g. 'generate'.
 * @param {HTMLElement|null} [o.dragArea] A top bar that also moves the window.
 * @param {boolean} [o.grip=true] With no drag area: whether to add the move grip (false: not movable by pointer).
 * @param {HTMLElement|null} [o.keyTarget] With no grip, the element that takes arrow keys for moving
 *   (made focusable). Default: the drag area.
 * @param {true|'small'|false} [o.resize=true] The resize grip.
 * @param {() => boolean} [o.resizeWhen] Shows the resize grip only while this is true
 *   (call `controls.refresh()` when it may have changed).
 * @param {boolean} [o.panel=false] A non-modal floating panel: clicking it brings it to the front.
 * @param {{ w: number, h: number }} [o.min] Smallest size.
 * @returns {{ refresh: () => void, reset: () => void }}
 */
export function makeWindowControls(node, { ext, kind, dragArea = null, grip = true, keyTarget = null, resize = true, resizeWhen = null, panel = false, min = null } = {}) {
    if (!node || node._stfControls) return node?._stfControls;
    const id = `${ext}:${kind}`;
    const minSize = min ?? (panel ? { w: 160, h: 80 } : { w: MIN_W, h: MIN_H });
    node._stfMin = minSize;
    // A window with a top bar moves by it and never shows a move grip; the grip is only for
    // windows without one. Panels never show a grip (D12).
    const useGrip = !panel && !dragArea && grip !== false;
    node.classList.add('stf-movable');
    if (resize) node.classList.add('stf-resizable');
    if (!useGrip) node.classList.add('stf-no-grip');
    if (panel) {
        node.classList.add('stf-panel');
        node.addEventListener('pointerdown', () => bringToFront(node), true);
        bringToFront(node);
    }

    const remember = (patch) => setWindowGeometry(id, patch);

    /* ----- move ----- */
    const startMove = () => {
        const rect = node.getBoundingClientRect();
        setPos(node, rect.left, rect.top);
        node.classList.add('stf-moving');
        return { left: rect.left, top: rect.top, pos: null, size: { w: node.offsetWidth, h: node.offsetHeight } };
    };
    const moveHandlers = {
        onStart: startMove,
        onMove: (st, dx, dy) => { st.pos = setPos(node, st.left + dx, st.top + dy, st.size); },
        onEnd: (st) => {
            node.classList.remove('stf-moving');
            if (st.pos) remember({ x: st.pos.x, y: st.pos.y });
        },
        onReset: () => {
            node.classList.remove('stf-moving');
            clearPos(node);
            remember({ x: undefined, y: undefined });
        },
        onKey: (dx, dy) => {
            const rect = node.getBoundingClientRect();
            const pos = setPos(node, rect.left + dx, rect.top + dy);
            remember({ x: pos.x, y: pos.y });
        },
    };

    const moveGrip = useGrip ? el('button', {
        type: 'button',
        class: 'stf-move-handle',
        title: 'Drag to move. Arrow keys also move it (hold Shift for bigger steps). Double-click or press Home to put it back.',
        attrs: { 'aria-label': 'Move window. Use arrow keys to move it; Home puts it back.' },
    }) : null;
    if (moveGrip) {
        node.append(moveGrip);
        wireGrip(moveGrip, moveHandlers);
    }
    const keys = !moveGrip ? (keyTarget ?? dragArea) : null;
    if (keys) {
        if (keys.tabIndex < 0) keys.tabIndex = 0;
        keys.classList.add('stf-move-key');
        if (!keys.title) keys.title = 'Drag to move. When this is focused, arrow keys move it (Shift for bigger steps) and Home puts it back.';
        wireKeys(keys, moveHandlers.onKey, moveHandlers.onReset);
    }
    if (dragArea) {
        dragArea.classList.add('stf-drag-area');
        wireGrip(dragArea, { ...moveHandlers, onKey: null, ignore: (event) => !!event.target.closest(interactive), area: true });
    }

    /* ----- resize ----- */
    let resizeGrip = null;
    if (resize) {
        resizeGrip = el('button', {
            type: 'button',
            class: ['stf-resize-handle', resize === 'small' ? 'stf-resize-handle--small' : ''],
            title: 'Drag to resize. Arrow keys also resize (hold Shift for bigger steps). Double-click or press Home to reset the size.',
            attrs: { 'aria-label': 'Resize window. Use arrow keys to change the size; Home resets it.' },
        });
        node.append(resizeGrip);
        wireGrip(resizeGrip, {
            onStart: () => {
                const rect = node.getBoundingClientRect();
                setPos(node, rect.left, rect.top); // the top-left corner stays put
                node.classList.add('stf-resizing');
                return { w: rect.width, h: rect.height, size: null };
            },
            onMove: (st, dx, dy) => {
                st.size = setSize(node, st.w + dx, st.h + dy, minSize);
                keepOnScreen(node);
            },
            onEnd: (st) => {
                node.classList.remove('stf-resizing');
                const rect = node.getBoundingClientRect();
                if (st.size) remember({ w: st.size.w, h: st.size.h, x: Math.round(rect.left), y: Math.round(rect.top) });
            },
            onReset: () => {
                node.classList.remove('stf-resizing');
                clearSize(node);
                remember({ w: undefined, h: undefined });
                keepOnScreen(node);
            },
            onKey: (dw, dh) => {
                const rect = node.getBoundingClientRect();
                setPos(node, rect.left, rect.top);
                const size = setSize(node, rect.width + dw, rect.height + dh, minSize);
                keepOnScreen(node);
                const r2 = node.getBoundingClientRect();
                remember({ w: size.w, h: size.h, x: Math.round(r2.left), y: Math.round(r2.top) });
            },
        });
    }

    let pending = false;
    let tries = 0;
    const refresh = () => {
        if (pending) { apply(); return; }
        if (!node.getClientRects().length) return;
        const canResize = resizeWhen ? !!resizeWhen() : true;
        if (resizeGrip) resizeGrip.hidden = !canResize;
        if (resize && !canResize) {
            // Collapsed: the height follows the content again (the width stays).
            for (const p of ['height', 'min-height', 'max-height']) node.style.removeProperty(p);
        } else if (resize && canResize && !node.style.getPropertyValue('height')) {
            const g = windowGeometry(id);
            if (Number.isFinite(g.w) && Number.isFinite(g.h)) setSize(node, g.w, g.h, minSize);
        }
        keepOnScreen(node);
    };

    const apply = () => {
        // Hidden now: placed when it is shown (refresh, or the host's applyPosition).
        if (!node.getClientRects().length) {
            pending = true;
            // Shown a moment later (a dialog opening): look again for a few frames.
            if (tries++ < 30) requestAnimationFrame(apply);
            return;
        }
        pending = false;
        const g = windowGeometry(id);
        if (resize && Number.isFinite(g.w) && Number.isFinite(g.h)) setSize(node, g.w, g.h, minSize);
        if (Number.isFinite(g.x) && Number.isFinite(g.y)) setPos(node, g.x, g.y);
        refresh();
    };
    requestAnimationFrame(apply);
    watchViewport();

    const controls = {
        refresh,
        /** Whether a place has been saved for this window on this device. */
        hasPlace: () => Number.isFinite(windowGeometry(id).x),
        /** Back to the default place and size. */
        reset() {
            clearPos(node);
            clearSize(node);
            remember({ x: undefined, y: undefined, w: undefined, h: undefined });
        },
    };
    node._stfControls = controls;
    return controls;
}

let watching = false;
function watchViewport() {
    if (watching) return;
    watching = true;
    window.addEventListener('resize', () => {
        for (const node of document.querySelectorAll('.stf-movable')) {
            if (node.isConnected && (node.tagName !== 'DIALOG' || node.open)) keepOnScreen(node);
        }
    });
    // "Reset window positions" in the framework drawer.
    onSettingsChanged(({ key }) => {
        if (key !== 'windows') return;
        for (const node of document.querySelectorAll('.stf-movable')) {
            clearPos(node);
            clearSize(node);
        }
    });
}
