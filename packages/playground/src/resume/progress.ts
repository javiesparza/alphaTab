import type { PreferencesStorage, TrackSelection } from '@coderline/alphatab-ui';
import { isRecord } from '../songsterr/shared';

/** Where a score was left: the tracks shown in the notation and the playback position. */
export interface ScoreProgress {
    tracks: TrackSelection;
    /** Playback position in MIDI ticks, independent of the playback speed. */
    tick: number;
    /** `Date.now()` of the last change; the scores used least recently are forgotten first. */
    updatedAt: number;
}

/** Storage key of the progress of every score opened in the Control demo. */
export const PROGRESS_STORAGE_KEY = 'alphatab.playground.control.progress.v1';
/** Scores whose progress is kept. */
export const MAX_REMEMBERED_SCORES = 200;

function isTrackSelection(value: unknown): value is TrackSelection {
    return (
        value === 'all' ||
        (Array.isArray(value) && value.length > 0 && value.every(index => Number.isInteger(index) && index >= 0))
    );
}

function isProgress(value: unknown): value is ScoreProgress {
    return (
        isRecord(value) &&
        isTrackSelection(value.tracks) &&
        typeof value.tick === 'number' &&
        Number.isFinite(value.tick) &&
        value.tick >= 0 &&
        typeof value.updatedAt === 'number' &&
        Number.isFinite(value.updatedAt)
    );
}

function sameTracks(a: TrackSelection, b: TrackSelection): boolean {
    if (a === 'all' || b === 'all') {
        return a === b;
    }
    return a.length === b.length && a.every((index, i) => index === b[i]);
}

/**
 * The progress of each score by its key (see `documentKey`), kept as JSON in a `PreferencesStorage`.
 * Every call reads the storage again, so tabs of the same origin share their progress.
 */
export class ScoreProgressStore {
    constructor(
        private readonly storage: PreferencesStorage,
        private readonly storageKey: string = PROGRESS_STORAGE_KEY,
        private readonly now: () => number = Date.now
    ) {}

    get(key: string): ScoreProgress | undefined {
        return this.read().get(key);
    }

    /** Merges `change` into the progress of `key`. Writes only when something changed. */
    update(key: string, change: Partial<Pick<ScoreProgress, 'tracks' | 'tick'>>): void {
        const entries = this.read();
        const current = entries.get(key);
        const tracks = change.tracks ?? current?.tracks ?? 'all';
        const tick = Math.max(0, Math.round(change.tick ?? current?.tick ?? 0));
        if (current && current.tick === tick && sameTracks(current.tracks, tracks)) {
            return;
        }
        entries.set(key, { tracks, tick, updatedAt: this.now() });
        const kept = [...entries].sort(([, a], [, b]) => b.updatedAt - a.updatedAt).slice(0, MAX_REMEMBERED_SCORES);
        this.storage.setItem(this.storageKey, JSON.stringify(Object.fromEntries(kept)));
    }

    private read(): Map<string, ScoreProgress> {
        const entries = new Map<string, ScoreProgress>();
        const raw = this.storage.getItem(this.storageKey);
        if (raw === null) {
            return entries;
        }
        let parsed: unknown;
        try {
            parsed = JSON.parse(raw);
        } catch {
            return entries;
        }
        if (isRecord(parsed)) {
            for (const [key, value] of Object.entries(parsed)) {
                if (isProgress(value)) {
                    entries.set(key, { tracks: value.tracks, tick: value.tick, updatedAt: value.updatedAt });
                }
            }
        }
        return entries;
    }
}
