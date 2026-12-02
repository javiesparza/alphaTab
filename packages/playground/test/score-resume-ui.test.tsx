// @vitest-environment jsdom
import type { ScoreDocument, ScoreDocumentState, ScoreSample } from '@coderline/alphatab-ui';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LastDocument } from '../src/resume/last-document';
import { createScoreResume, type ScoreResume, useScoreResume } from '../src/resume/use-score-resume';
import { FakeApi, memoryStorage } from './resume-fixture';

const mocks = vi.hoisted(() => ({
    api: null as unknown,
    controls: null as { seekToTick: (tick: number) => void } | null
}));
vi.mock('@coderline/alphatab-react', () => ({ useAlphaTabApi: () => mocks.api }));
vi.mock('@coderline/alphatab-ui', () => ({
    usePlayerControls: () => mocks.controls,
    localStoragePreferences: { getItem: () => null, setItem: () => {} }
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const roots: Root[] = [];

const bytes = new Uint8Array([80, 75, 3, 4]);

const song = {
    id: 7,
    kind: 'binary',
    fileName: 'Song.gp',
    color: 'green',
    initialTracks: 'all',
    source: { bytes, name: 'Song.gp' },
    link: null
} satisfies ScoreDocument;

function documentState(document: ScoreDocument | null = null) {
    return {
        document,
        text: '',
        setText: vi.fn(),
        texResult: null,
        loadError: null as string | null,
        openSample: vi.fn(),
        openFile: vi.fn(async (_file: File, _signal?: AbortSignal, _options?: object) => {}),
        openTex: vi.fn(),
        reload: vi.fn(),
        buildShareUrl: vi.fn(async () => null)
    } satisfies ScoreDocumentState;
}

function resumeWith() {
    const storage = memoryStorage();
    const lastDocument = { load: vi.fn(async () => null), save: vi.fn(async (_document: LastDocument) => {}) };
    const resume = createScoreResume(
        { findSample: () => undefined, defaultSampleId: 'default' },
        { storage, lastDocument }
    );
    return { resume, lastDocument };
}

async function mount(doc: ScoreDocumentState, resume: ScoreResume) {
    let current!: ScoreDocumentState;
    function Probe({ state }: { state: ScoreDocumentState }) {
        current = useScoreResume(state, resume);
        return null;
    }
    const root = createRoot(document.createElement('div'));
    roots.push(root);
    await act(async () => root.render(<Probe state={doc} />));
    return {
        current: () => current,
        rerender: (state: ScoreDocumentState) => act(async () => root.render(<Probe state={state} />))
    };
}

beforeEach(() => {
    mocks.api = null;
    mocks.controls = null;
});

afterEach(async () => {
    await act(async () => {
        for (const root of roots.splice(0)) {
            root.unmount();
        }
    });
    vi.useRealTimers();
    vi.clearAllMocks();
});

describe('Control player resume', () => {
    it('opens files and samples with the tracks they showed last', async () => {
        const { resume } = resumeWith();
        resume.progress.update('file:Song.gp', { tracks: [1, 2] });
        resume.progress.update('sample:songsterr:1:2', { tracks: [0] });
        const doc = documentState();
        const page = await mount(doc, resume);

        const file = new File([bytes], 'Song.gp');
        await act(async () => page.current().openFile(file));
        expect(doc.openFile).toHaveBeenLastCalledWith(file, undefined, { tracks: [1, 2] });

        const other = new File([bytes], 'Other.gp');
        const signal = new AbortController().signal;
        await act(async () => page.current().openFile(other, signal));
        expect(doc.openFile).toHaveBeenLastCalledWith(other, signal, { tracks: undefined });

        await act(async () => page.current().openFile(file, undefined, { tracks: [0] }));
        expect(doc.openFile).toHaveBeenLastCalledWith(file, undefined, { tracks: [0] });

        const sample: ScoreSample = {
            id: 'songsterr:1:2',
            fileName: 'Imported.json',
            color: 'blue',
            source: { json: '{}', name: 'Imported.json' }
        };
        await act(async () => page.current().openSample(sample));
        expect(doc.openSample).toHaveBeenLastCalledWith(sample, { tracks: [0] });
    });

    it('keeps a newly loaded document for the next visit and returns to its position', async () => {
        vi.useFakeTimers();
        const api = new FakeApi();
        mocks.api = api.asApi();
        mocks.controls = { seekToTick: vi.fn((tick: number) => api.moveTo(tick, true)) };
        const { resume, lastDocument } = resumeWith();
        resume.progress.update('file:Song.gp', { tick: 9000 });
        const page = await mount(documentState(song), resume);

        api.loadScore(2);
        expect(lastDocument.save).toHaveBeenCalledWith({
            key: 'file:Song.gp',
            fileName: 'Song.gp',
            color: 'green',
            content: { kind: 'bytes', bytes, name: 'Song.gp' }
        });
        api.loadMidi();
        vi.advanceTimersByTime(0);
        expect(mocks.controls.seekToTick).toHaveBeenCalledWith(9000);

        api.loadScore(2);
        expect(lastDocument.save).toHaveBeenCalledOnce();

        await page.rerender(documentState({ ...song, id: 8, link: { sample: 'file:Song.gp' } }));
        api.loadScore(2);
        expect(lastDocument.save).toHaveBeenCalledOnce();
    });

    it('records the open score again after another document fails to open', async () => {
        const api = new FakeApi();
        mocks.api = api.asApi();
        mocks.controls = { seekToTick: vi.fn() };
        const { resume } = resumeWith();
        const doc = documentState(song);
        doc.openFile.mockRejectedValueOnce(new DOMException('Canceled.', 'AbortError'));
        const page = await mount(doc, resume);
        api.loadScore(1);
        api.loadMidi();

        await act(async () => {
            await expect(page.current().openFile(new File([bytes], 'Broken.gp'))).rejects.toThrow('Canceled.');
        });
        api.moveTo(5000, true);
        expect(resume.progress.get('file:Song.gp')?.tick).toBe(5000);

        await act(async () => page.current().openFile(new File([bytes], 'Unreadable.gp')));
        api.moveTo(6000, true);
        expect(resume.progress.get('file:Song.gp')?.tick).toBe(5000);
        await page.rerender({ ...documentState(song), loadError: 'Unsupported format.' });
        api.moveTo(7000, true);
        expect(resume.progress.get('file:Song.gp')?.tick).toBe(7000);

        await page.rerender(documentState(song));
        await act(async () => page.current().openFile(new File(['3.3.'], 'Broken.alphatex')));
        api.moveTo(7500, true);
        expect(resume.progress.get('file:Song.gp')?.tick).toBe(7000);
        await page.rerender({
            ...documentState(song),
            texResult: { rendered: false, diagnostics: [], text: '3.3.' }
        });
        api.moveTo(8000, true);
        expect(resume.progress.get('file:Song.gp')?.tick).toBe(8000);
    });
});
