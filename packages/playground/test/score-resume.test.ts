// @vitest-environment jsdom
import * as alphaTab from '@coderline/alphatab';
import type { ScoreDocument, ScoreDocumentAdapter } from '@coderline/alphatab-ui';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { documentKey, lastDocumentOf, resumableDocuments } from '../src/resume/documents';
import { type LastDocument, type LastDocumentStore, readLastDocument } from '../src/resume/last-document';
import { MAX_REMEMBERED_SCORES, ScoreProgressStore } from '../src/resume/progress';
import { RESTORE_TIMEOUT_MS, SAVE_INTERVAL_MS, ScoreProgressTracker } from '../src/resume/progress-tracker';
import { BEAT_BOUNDS, FakeApi, memoryStorage } from './resume-fixture';

const KEY = 'test.progress';

function progressStore(now = () => 1) {
    const storage = memoryStorage();
    return { storage, progress: new ScoreProgressStore(storage, KEY, now) };
}

const bytes = new Uint8Array([80, 75, 3, 4]);

const localFile = {
    id: 1,
    kind: 'binary',
    fileName: 'Song.gp',
    color: 'green',
    initialTracks: 'all',
    source: { bytes, name: 'Song.gp' },
    link: null
} satisfies ScoreDocument;

const defaultSample = {
    id: 2,
    kind: 'binary',
    fileName: 'full-song.gp5',
    color: 'indigo',
    initialTracks: [0],
    source: { url: '/full-song.gp5' },
    link: { sample: 'default' }
} satisfies ScoreDocument;

const importedJson = {
    id: 3,
    kind: 'binary',
    fileName: 'Imported.json',
    color: 'blue',
    initialTracks: 'all',
    source: { json: '{"tracks":[]}', name: 'Imported.json' },
    link: { sample: 'songsterr:1:2' }
} satisfies ScoreDocument;

const lick = {
    id: 4,
    kind: 'tex',
    fileName: 'lick.alphatex',
    color: 'red',
    initialTracks: 'all',
    originalText: '3.3.4'
} satisfies ScoreDocument;

const base: ScoreDocumentAdapter = {
    findSample: id =>
        id === 'default'
            ? { id, fileName: 'full-song.gp5', color: 'indigo', source: { url: '/full-song.gp5' } }
            : undefined,
    defaultSampleId: 'default',
    readLink: () => Promise.resolve({ sample: 'default', tracks: [0] })
};

function lastDocuments(last: LastDocument | null | Error) {
    return {
        load: vi.fn(async (): Promise<LastDocument | null> => {
            if (last instanceof Error) {
                throw last;
            }
            return last;
        }),
        save: vi.fn(async (_document: LastDocument) => {})
    } satisfies LastDocumentStore;
}

describe('score progress store', () => {
    it('merges changes per score and writes only when something changed', () => {
        const { storage, progress } = progressStore();
        progress.update('file:a.gp', { tracks: [2, 0] });
        progress.update('file:a.gp', { tick: 1234.4 });
        expect(progress.get('file:a.gp')).toEqual({ tracks: [2, 0], tick: 1234, updatedAt: 1 });
        expect(progress.get('file:b.gp')).toBeUndefined();
        const writes = storage.setItem.mock.calls.length;
        progress.update('file:a.gp', { tick: 1234, tracks: [2, 0] });
        expect(storage.setItem).toHaveBeenCalledTimes(writes);
        progress.update('file:a.gp', { tracks: 'all' });
        expect(progress.get('file:a.gp')?.tracks).toBe('all');
    });

    it('ignores unreadable storage and entries', () => {
        const { storage, progress } = progressStore();
        storage.values.set(KEY, '{broken');
        expect(progress.get('file:a.gp')).toBeUndefined();
        storage.values.set(
            KEY,
            JSON.stringify({
                'file:ok.gp': { tracks: [1], tick: 5, updatedAt: 1 },
                'file:tracks.gp': { tracks: [-1], tick: 5, updatedAt: 1 },
                'file:none.gp': { tracks: [], tick: 5, updatedAt: 1 },
                'file:tick.gp': { tracks: 'all', tick: 'late', updatedAt: 1 }
            })
        );
        expect(progress.get('file:ok.gp')).toEqual({ tracks: [1], tick: 5, updatedAt: 1 });
        expect(progress.get('file:tracks.gp')).toBeUndefined();
        expect(progress.get('file:none.gp')).toBeUndefined();
        expect(progress.get('file:tick.gp')).toBeUndefined();
    });

    it('forgets the scores used least recently', () => {
        let now = 0;
        const { progress } = progressStore(() => ++now);
        for (let i = 0; i <= MAX_REMEMBERED_SCORES; i++) {
            progress.update(`file:${i}.gp`, { tick: i + 1 });
        }
        expect(progress.get('file:0.gp')).toBeUndefined();
        expect(progress.get('file:1.gp')?.tick).toBe(2);
        expect(progress.get(`file:${MAX_REMEMBERED_SCORES}.gp`)?.tick).toBe(MAX_REMEMBERED_SCORES + 1);
    });
});

describe('last document records', () => {
    it('reads only complete records of this version', () => {
        const last: LastDocument = {
            key: 'file:Song.gp',
            fileName: 'Song.gp',
            color: 'green',
            content: { kind: 'bytes', bytes, name: 'Song.gp' }
        };
        expect(readLastDocument({ version: 1, ...last })).toEqual(last);
        expect(readLastDocument({ version: 2, ...last })).toBeNull();
        expect(readLastDocument({ version: 1, ...last, content: { kind: 'bytes', bytes: [1], name: 'x' } })).toBeNull();
        expect(readLastDocument({ version: 1, ...last, content: { kind: 'zip' } })).toBeNull();
        expect(readLastDocument({ version: 1, ...last, key: 3 })).toBeNull();
        expect(readLastDocument(undefined)).toBeNull();
    });
});

describe('resumable documents', () => {
    it('keys files by name and samples by id', () => {
        expect(documentKey(localFile)).toBe('file:Song.gp');
        expect(documentKey(defaultSample)).toBe('sample:default');
        expect(documentKey({ ...localFile, link: { sample: 'file:Song.gp' } })).toBe('file:Song.gp');
        expect(documentKey({ ...defaultSample, link: { url: '/x.gp' } })).toBe('url:/x.gp');
        expect(documentKey(lick)).toBe('file:lick.alphatex');
        expect(documentKey({ ...lick, sampleId: 'riff' })).toBe('sample:riff');
    });

    it('keeps what reopens a document: the bytes of files, the JSON of imports and the id of samples', () => {
        expect(lastDocumentOf(localFile, '', base)).toEqual({
            key: 'file:Song.gp',
            fileName: 'Song.gp',
            color: 'green',
            content: { kind: 'bytes', bytes, name: 'Song.gp' }
        });
        expect(lastDocumentOf(importedJson, '', base)?.content).toEqual({
            kind: 'json',
            json: '{"tracks":[]}',
            name: 'Imported.json'
        });
        expect(lastDocumentOf(defaultSample, '', base)?.content).toEqual({ kind: 'sample', id: 'default' });
        expect(lastDocumentOf({ ...localFile, link: { sample: 'file:Song.gp' } }, '', base)).toBeNull();
        expect(lastDocumentOf({ ...defaultSample, link: { url: '/x.gp' } }, '', base)).toBeNull();
        expect(lastDocumentOf(lick, '5.3.4', base)?.content).toEqual({ kind: 'tex', tex: '5.3.4' });
    });

    it('opens the default document with its tracks when there is no last one', async () => {
        const store = lastDocuments(null);
        const documents = resumableDocuments({ base, lastDocument: store, progress: progressStore().progress });
        await expect(documents.readLink!()).resolves.toEqual({ sample: 'default', tracks: [0] });
        await documents.readLink!();
        expect(store.load).toHaveBeenCalledOnce();
    });

    it('reopens the last file with the tracks it showed', async () => {
        const { progress } = progressStore();
        progress.update('file:Song.gp', { tracks: [1] });
        const documents = resumableDocuments({
            base,
            lastDocument: lastDocuments({
                key: 'file:Song.gp',
                fileName: 'Song.gp',
                color: 'green',
                content: { kind: 'bytes', bytes, name: 'Song.gp' }
            }),
            progress
        });
        await expect(documents.readLink!()).resolves.toEqual({ sample: 'file:Song.gp', tracks: [1] });
        expect(documents.findSample('file:Song.gp')).toEqual({
            id: 'file:Song.gp',
            fileName: 'Song.gp',
            color: 'green',
            source: { bytes, name: 'Song.gp' }
        });
        expect(documents.findSample('default')?.fileName).toBe('full-song.gp5');
    });

    it('reopens a sample by id, with its own tracks or else those of the default link', async () => {
        const sample: LastDocument = {
            key: 'sample:default',
            fileName: 'full-song.gp5',
            color: 'indigo',
            content: { kind: 'sample', id: 'default' }
        };
        const fresh = resumableDocuments({
            base,
            lastDocument: lastDocuments(sample),
            progress: progressStore().progress
        });
        await expect(fresh.readLink!()).resolves.toEqual({ sample: 'default', tracks: [0] });

        const { progress } = progressStore();
        progress.update('sample:default', { tracks: [3, 4] });
        const used = resumableDocuments({ base, lastDocument: lastDocuments(sample), progress });
        await expect(used.readLink!()).resolves.toEqual({ sample: 'default', tracks: [3, 4] });

        const gone = resumableDocuments({
            base,
            lastDocument: lastDocuments({ ...sample, content: { kind: 'sample', id: 'removed' } }),
            progress
        });
        await expect(gone.readLink!()).resolves.toEqual({ sample: 'default', tracks: [0] });
    });

    it('falls back to the default document when the last one cannot be read', async () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        const documents = resumableDocuments({
            base,
            lastDocument: lastDocuments(new Error('Storage blocked.')),
            progress: progressStore().progress
        });
        await expect(documents.readLink!()).resolves.toEqual({ sample: 'default', tracks: [0] });
        expect(warn).toHaveBeenCalled();
        warn.mockRestore();
    });
});

describe('score progress tracker', () => {
    let detach: (() => void) | undefined;

    beforeEach(() => {
        vi.useFakeTimers();
    });

    afterEach(() => {
        detach?.();
        detach = undefined;
        vi.useRealTimers();
    });

    function track(options: { api?: FakeApi; key?: () => string | null; confirmSeeks?: boolean } = {}) {
        const { progress, storage } = progressStore();
        const api = options.api ?? new FakeApi();
        const seek = vi.fn((tick: number) => {
            if (options.confirmSeeks ?? true) {
                api.moveTo(tick, true);
            }
        });
        const loaded = vi.fn();
        const tracker = new ScoreProgressTracker(api.asApi(), {
            progress,
            documentKey: options.key ?? (() => 'file:Song.gp'),
            seek,
            onScoreLoaded: loaded
        });
        detach = tracker.attach();
        return { api, progress, storage, tracker, seek, loaded };
    }

    it('records the shown tracks and the position, during playback at most once a second', () => {
        const { api, progress, loaded } = track();
        api.loadScore(3);
        expect(loaded).toHaveBeenCalledOnce();
        api.loadMidi();
        api.render([2, 0]);
        expect(progress.get('file:Song.gp')).toMatchObject({ tracks: [0, 2], tick: 0 });

        api.moveTo(1000);
        api.moveTo(2000);
        expect(progress.get('file:Song.gp')?.tick).toBe(0);
        vi.advanceTimersByTime(SAVE_INTERVAL_MS);
        expect(progress.get('file:Song.gp')?.tick).toBe(2000);

        api.moveTo(2500);
        api.pause();
        expect(progress.get('file:Song.gp')?.tick).toBe(2500);
        api.moveTo(9000, true);
        expect(progress.get('file:Song.gp')?.tick).toBe(9000);

        api.render([0, 1, 2]);
        expect(progress.get('file:Song.gp')?.tracks).toBe('all');
    });

    it('returns to the saved position once the MIDI is loaded and scrolls it into view once rendered', () => {
        const { api, progress, seek } = track();
        progress.update('file:Song.gp', { tracks: [1], tick: 50000 });
        api.loadScore(2, [1]);
        api.moveTo(70000);
        api.loadMidi();
        expect(seek).not.toHaveBeenCalled();
        vi.advanceTimersByTime(0);
        expect(seek).toHaveBeenCalledWith(50000);
        expect(progress.get('file:Song.gp')?.tick).toBe(50000);
        expect(api.uiFacade.scrollToY).not.toHaveBeenCalled();

        api.render();
        const { scrollOffsetY, scrollSpeed } = api.settings.player;
        expect(api.uiFacade.scrollToY).toHaveBeenCalledWith(
            api.scrollContainer,
            100 + BEAT_BOUNDS.barBounds.masterBarBounds.realBounds.y + scrollOffsetY,
            scrollSpeed
        );
        api.render();
        expect(api.uiFacade.scrollToY).toHaveBeenCalledOnce();

        api.moveTo(51000, true);
        expect(progress.get('file:Song.gp')?.tick).toBe(51000);
    });

    it('scrolls horizontally in the horizontal layout', () => {
        const { api, progress } = track();
        api.settings.display.layoutMode = alphaTab.LayoutMode.Horizontal;
        progress.update('file:Song.gp', { tick: 5000 });
        api.loadScore(1);
        api.render();
        api.loadMidi();
        vi.advanceTimersByTime(0);
        expect(api.uiFacade.scrollToX).toHaveBeenCalledWith(
            api.scrollContainer,
            BEAT_BOUNDS.barBounds.masterBarBounds.realBounds.x + api.settings.player.scrollOffsetX,
            api.settings.player.scrollSpeed
        );
        expect(api.uiFacade.scrollToY).not.toHaveBeenCalled();
    });

    it('starts at the beginning when the saved position is past the end of the file', () => {
        const { api, progress, seek } = track();
        progress.update('file:Song.gp', { tick: 200000 });
        api.loadScore(1);
        api.loadMidi(100000);
        vi.advanceTimersByTime(0);
        expect(seek).not.toHaveBeenCalled();
        api.moveTo(300, true);
        expect(progress.get('file:Song.gp')?.tick).toBe(300);
    });

    it('records positions again when the player never confirms the restored one', () => {
        const { api, progress, seek } = track({ confirmSeeks: false });
        progress.update('file:Song.gp', { tick: 50000 });
        api.loadScore(1);
        api.loadMidi();
        vi.advanceTimersByTime(0);
        expect(seek).toHaveBeenCalledWith(50000);
        api.moveTo(10, true);
        expect(progress.get('file:Song.gp')?.tick).toBe(50000);
        vi.advanceTimersByTime(RESTORE_TIMEOUT_MS);
        api.moveTo(20, true);
        expect(progress.get('file:Song.gp')?.tick).toBe(20);
    });

    it('starts over, as before, when the MIDI of the same score is regenerated', () => {
        const { api, progress, seek } = track();
        progress.update('file:Song.gp', { tick: 50000 });
        api.loadScore(1);
        api.loadMidi();
        vi.advanceTimersByTime(0);
        expect(seek).toHaveBeenCalledOnce();
        api.loadMidi();
        vi.advanceTimersByTime(0);
        expect(seek).toHaveBeenCalledOnce();
        expect(progress.get('file:Song.gp')?.tick).toBe(0);
    });

    it('keeps the position of a score while another document opens, which stops playback', () => {
        let key = 'file:Song.gp';
        const { api, progress, tracker } = track({ key: () => key });
        api.loadScore(1);
        api.loadMidi();
        api.moveTo(30000);
        tracker.beginOpen();
        expect(progress.get('file:Song.gp')?.tick).toBe(30000);
        api.moveTo(0, true);
        api.pause(true);
        expect(progress.get('file:Song.gp')?.tick).toBe(30000);

        key = 'file:Other.gp';
        api.loadScore(2);
        api.moveTo(31000);
        api.loadMidi();
        api.moveTo(700, true);
        expect(progress.get('file:Other.gp')?.tick).toBe(700);
        expect(progress.get('file:Song.gp')?.tick).toBe(30000);
    });

    it('records the current score again when the other document did not open', () => {
        const { api, progress, tracker } = track();
        api.loadScore(1);
        api.loadMidi();
        tracker.beginOpen();
        api.moveTo(800, true);
        expect(progress.get('file:Song.gp')?.tick).toBe(0);
        tracker.cancelOpen();
        api.moveTo(900, true);
        expect(progress.get('file:Song.gp')?.tick).toBe(900);
    });

    it('follows a score alphaTab loaded before tracking started', () => {
        const api = new FakeApi();
        api.loadScore(1);
        api.loadMidi();
        const { progress, storage } = progressStore();
        progress.update('file:Song.gp', { tick: 4000 });
        const seek = vi.fn();
        detach = new ScoreProgressTracker(api.asApi(), {
            progress,
            documentKey: () => 'file:Song.gp',
            seek
        }).attach();
        vi.advanceTimersByTime(0);
        expect(seek).toHaveBeenCalledWith(4000);
        expect(storage.setItem).toHaveBeenCalledOnce();
    });

    it('writes the latest position when the page is hidden or tracking stops', () => {
        const { api, progress } = track();
        api.loadScore(1);
        api.loadMidi();
        api.moveTo(7000);
        window.dispatchEvent(new Event('pagehide'));
        expect(progress.get('file:Song.gp')?.tick).toBe(7000);
        api.moveTo(8000);
        detach!();
        detach = undefined;
        expect(progress.get('file:Song.gp')?.tick).toBe(8000);
        expect(api.playerPositionChanged.size).toBe(0);
        api.moveTo(9000, true);
        expect(progress.get('file:Song.gp')?.tick).toBe(8000);
    });

    it('ignores scores loaded without a document', () => {
        const { api, storage, loaded } = track({ key: () => null });
        api.loadScore(1);
        api.loadMidi();
        api.render();
        api.moveTo(500, true);
        expect(loaded).not.toHaveBeenCalled();
        expect(storage.setItem).not.toHaveBeenCalled();
    });
});
