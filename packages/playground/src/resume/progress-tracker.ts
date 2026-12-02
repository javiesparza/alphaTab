import * as alphaTab from '@coderline/alphatab';
import type { AlphaTabApi, model, synth } from '@coderline/alphatab';
import type { ScoreProgressStore } from './progress';

/** During playback the position is written at most this often; seeks, pauses and leaving the page write it at once. */
export const SAVE_INTERVAL_MS = 1000;
/** A restore the player never confirms gives way to the positions it reports after this. */
export const RESTORE_TIMEOUT_MS = 5000;
/** A reported position this close to the restored one shows that the player arrived there. */
const RESTORE_TOLERANCE_TICKS = 960;

export interface ScoreProgressTrackerOptions {
    progress: ScoreProgressStore;
    /** The key of the open document, `null` without one; read whenever alphaTab loads a score. */
    documentKey(): string | null;
    /** Moves the playback position, as the transport does. */
    seek(tick: number): void;
    /** alphaTab loaded a score of the open document, e.g. to keep the document for the next visit. */
    onScoreLoaded?(): void;
}

interface Restore {
    tick: number;
    /** The player was sent to `tick`; the restore completes once it reports a position there. */
    sent: boolean;
}

/**
 * Scrolls the bar playing at `tick` into view as alphaTab's continuous scrolling does, whatever the scroll mode is.
 * Needs the rendered notation and the MIDI of the score.
 */
export function revealTick(api: AlphaTabApi, tick: number): void {
    const beat = api.tickCache?.findBeat(new Set(api.tracks.map(track => track.index)), tick)?.beat;
    const bounds = beat ? api.boundsLookup?.findBeat(beat) : null;
    if (!bounds) {
        return;
    }
    const bar = bounds.barBounds.masterBarBounds.realBounds;
    const ui = api.uiFacade;
    const scroll = ui.getScrollContainer();
    const { display, player } = api.settings;
    if (display.layoutMode === alphaTab.LayoutMode.Horizontal) {
        ui.scrollToX(scroll, bar.x + player.scrollOffsetX, player.scrollSpeed);
    } else {
        const offset = ui.getOffset(scroll, api.container).y;
        ui.scrollToY(scroll, offset + bar.y + player.scrollOffsetY, player.scrollSpeed);
    }
}

/**
 * Remembers the rendered tracks and the playback position of the open document and returns to the position when
 * the document's score loads again. Positions are MIDI ticks reported by the player; a saved position is restored
 * once the MIDI of the score is loaded and scrolled into view once the notation is rendered.
 */
export class ScoreProgressTracker {
    private score: model.Score | null = null;
    private key: string | null = null;
    /** The MIDI of `score` is in the player; positions reported before belong to the previous score. */
    private midiLoaded = false;
    private rendered = false;
    /** Another document is being opened, and loading it stops playback: that is not where the score was left. */
    private opening = false;
    private restore: Restore | null = null;
    private reveal: number | null = null;
    private restoreTimer: ReturnType<typeof setTimeout> | undefined;
    private pending: { key: string; tick: number } | null = null;
    private saveTimer: ReturnType<typeof setTimeout> | undefined;

    constructor(
        private readonly api: AlphaTabApi,
        private readonly options: ScoreProgressTrackerOptions
    ) {}

    /** Starts tracking, including a score alphaTab has loaded already. Returns the function that stops it. */
    attach(): () => void {
        const api = this.api;
        const unsubscribers = [
            api.scoreLoaded.on(score => this.onScoreLoaded(score)),
            api.midiLoaded.on(e => this.onMidiLoaded(e)),
            api.playerPositionChanged.on(e => this.onPositionChanged(e)),
            api.playerStateChanged.on(e => this.onStateChanged(e)),
            api.postRenderFinished.on(() => this.onRendered())
        ];
        const onVisibilityChange = () => {
            if (document.visibilityState === 'hidden') {
                this.flush();
            }
        };
        window.addEventListener('pagehide', this.flush);
        document.addEventListener('visibilitychange', onVisibilityChange);
        return () => {
            for (const unsubscribe of unsubscribers) {
                unsubscribe();
            }
            window.removeEventListener('pagehide', this.flush);
            document.removeEventListener('visibilitychange', onVisibilityChange);
            clearTimeout(this.restoreTimer);
            this.flush();
        };
    }

    /** Another document is about to load: keeps the position of the current one as it is now. */
    beginOpen(): void {
        this.flush();
        this.opening = true;
    }

    /** The document did not open; the current score stays. */
    cancelOpen(): void {
        this.opening = false;
    }

    /** Writes the latest reported position. */
    readonly flush = (): void => {
        clearTimeout(this.saveTimer);
        this.saveTimer = undefined;
        const pending = this.pending;
        this.pending = null;
        if (pending) {
            this.options.progress.update(pending.key, { tick: pending.tick });
        }
    };

    private onScoreLoaded(score: model.Score): void {
        if (score === this.score) {
            return;
        }
        this.flush();
        this.endRestore();
        this.score = score;
        this.key = this.options.documentKey();
        this.opening = false;
        this.midiLoaded = false;
        this.rendered = false;
        this.reveal = null;
        const saved = this.key === null ? undefined : this.options.progress.get(this.key);
        this.restore = saved && saved.tick > 0 ? { tick: saved.tick, sent: false } : null;
        if (this.key !== null) {
            this.options.onScoreLoaded?.();
        }
    }

    private onMidiLoaded(e: synth.PositionChangedEventArgs): void {
        // Settings changes regenerate the MIDI of the same score; the player starts over then, as without resuming.
        if (!this.score || this.midiLoaded) {
            return;
        }
        this.midiLoaded = true;
        const restore = this.restore;
        if (!restore) {
            return;
        }
        if (restore.tick >= e.endTick) {
            // The file got shorter since.
            this.restore = null;
            return;
        }
        // alphaTab moves to the start right after this event, and attaches backing-track audio only afterwards.
        this.restoreTimer = setTimeout(() => {
            restore.sent = true;
            this.restoreTimer = setTimeout(() => this.endRestore(), RESTORE_TIMEOUT_MS);
            this.options.seek(restore.tick);
        }, 0);
    }

    private onPositionChanged(e: synth.PositionChangedEventArgs): void {
        const key = this.key;
        if (key === null || !this.midiLoaded || this.opening) {
            return;
        }
        const restore = this.restore;
        if (restore) {
            // Until it arrives, the player reports the start of the song it just loaded.
            if (restore.sent && Math.abs(e.currentTick - restore.tick) <= RESTORE_TOLERANCE_TICKS) {
                this.endRestore();
                this.reveal = restore.tick;
                this.revealWhenRendered();
            }
            return;
        }
        this.pending = { key, tick: e.currentTick };
        if (e.isSeek) {
            this.flush();
        } else {
            this.saveTimer ??= setTimeout(this.flush, SAVE_INTERVAL_MS);
        }
    }

    private onStateChanged(e: synth.PlayerStateChangedEventArgs): void {
        if (e.state === alphaTab.synth.PlayerState.Paused) {
            this.flush();
        }
    }

    private onRendered(): void {
        const score = this.score;
        if (this.key === null || !score || this.api.score !== score) {
            return;
        }
        this.rendered = true;
        const shown = this.api.tracks.map(track => track.index).sort((a, b) => a - b);
        if (shown.length > 0) {
            this.options.progress.update(this.key, { tracks: shown.length === score.tracks.length ? 'all' : shown });
        }
        this.revealWhenRendered();
    }

    private endRestore(): void {
        clearTimeout(this.restoreTimer);
        this.restoreTimer = undefined;
        this.restore = null;
    }

    private revealWhenRendered(): void {
        if (this.reveal === null || !this.rendered) {
            return;
        }
        const tick = this.reveal;
        this.reveal = null;
        revealTick(this.api, tick);
    }
}
