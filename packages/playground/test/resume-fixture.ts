import * as alphaTab from '@coderline/alphatab';
import type { AlphaTabApi, model } from '@coderline/alphatab';
import type { PreferencesStorage } from '@coderline/alphatab-ui';
import { vi } from 'vitest';

export function memoryStorage() {
    const values = new Map<string, string>();
    const storage = {
        values,
        getItem: (key: string) => values.get(key) ?? null,
        setItem: vi.fn((key: string, value: string) => {
            values.set(key, value);
        })
    };
    return storage satisfies PreferencesStorage;
}

/** An alphaTab event; like alphaTab's own, it replays existing state to a new listener. */
export class FakeEmitter<T> {
    private readonly listeners = new Set<(arg: T) => void>();

    constructor(private readonly replay?: () => T | null) {}

    get size(): number {
        return this.listeners.size;
    }

    on(listener: (arg: T) => void): () => void {
        this.listeners.add(listener);
        const current = this.replay?.() ?? null;
        if (current !== null) {
            listener(current);
        }
        return () => {
            this.listeners.delete(listener);
        };
    }

    off(listener: (arg: T) => void): void {
        this.listeners.delete(listener);
    }

    emit(arg: T): void {
        for (const listener of [...this.listeners]) {
            listener(arg);
        }
    }
}

export function position(tick: number, endTick: number, isSeek: boolean) {
    return new alphaTab.synth.PositionChangedEventArgs(tick, endTick, tick, endTick, isSeek, 120, 120);
}

/** Where the fake notation places every beat. */
export const BEAT_BOUNDS = { barBounds: { masterBarBounds: { realBounds: { x: 30, y: 400, w: 200, h: 150 } } } };

/** The parts of `AlphaTabApi` the resume tracker uses, driven by the test like alphaTab drives the real one. */
export class FakeApi {
    score: model.Score | null = null;
    tracks: model.Track[] = [];
    midi: alphaTab.synth.PositionChangedEventArgs | null = null;
    tickCache: { findBeat: () => { beat: object } } | null = null;
    boundsLookup: { findBeat: () => typeof BEAT_BOUNDS } | null = null;
    endTick = 100000;
    readonly settings = new alphaTab.Settings();
    readonly container = {};
    readonly scrollContainer = {};
    readonly uiFacade = {
        getScrollContainer: () => this.scrollContainer,
        getOffset: vi.fn(() => ({ x: 0, y: 100, w: 800, h: 600 })),
        scrollToX: vi.fn(),
        scrollToY: vi.fn()
    };
    readonly scoreLoaded = new FakeEmitter<model.Score>(() => this.score);
    readonly midiLoaded = new FakeEmitter<alphaTab.synth.PositionChangedEventArgs>(() => this.midi);
    readonly playerPositionChanged = new FakeEmitter<alphaTab.synth.PositionChangedEventArgs>();
    readonly playerStateChanged = new FakeEmitter<alphaTab.synth.PlayerStateChangedEventArgs>();
    readonly postRenderFinished = new FakeEmitter<void>();

    asApi(): AlphaTabApi {
        return this as unknown as AlphaTabApi;
    }

    /** `renderScore`: a new score rendering `shown`, whose MIDI and notation follow later. */
    loadScore(trackCount: number, shown: number[] = [0]): model.Score {
        const score = new alphaTab.model.Score();
        for (let i = 0; i < trackCount; i++) {
            score.addTrack(new alphaTab.model.Track());
        }
        this.score = score;
        this.tracks = shown.map(index => score.tracks[index]);
        this.midi = null;
        this.tickCache = null;
        this.boundsLookup = null;
        this.scoreLoaded.emit(score);
        return score;
    }

    /** The player loaded the MIDI of the score; it reports the song start right after. */
    loadMidi(endTick = this.endTick): void {
        this.endTick = endTick;
        this.midi = position(0, endTick, false);
        this.tickCache = { findBeat: () => ({ beat: {} }) };
        this.midiLoaded.emit(this.midi);
        this.moveTo(0, true);
    }

    render(shown?: number[]): void {
        if (shown) {
            this.tracks = shown.map(index => this.score!.tracks[index]);
        }
        this.boundsLookup = { findBeat: () => BEAT_BOUNDS };
        this.postRenderFinished.emit();
    }

    moveTo(tick: number, isSeek = false): void {
        this.playerPositionChanged.emit(position(tick, this.endTick, isSeek));
    }

    pause(stopped = false): void {
        this.playerStateChanged.emit(
            new alphaTab.synth.PlayerStateChangedEventArgs(alphaTab.synth.PlayerState.Paused, stopped)
        );
    }
}
