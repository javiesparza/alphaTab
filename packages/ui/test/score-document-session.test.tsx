import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ScoreDocumentAdapter, ScoreDocumentState } from '../src/editor/use-score-document';

const controls = {
    loadTex: vi.fn(() => ({ rendered: true, diagnostics: [] })),
    loadSource: vi.fn(async () => {})
};

vi.mock('../src/player/PlayerProvider', () => ({
    usePlayerControls: () => controls,
    usePlayerSelector: (select: (state: { renderedTracks: never[]; tracks: never[] }) => unknown) =>
        select({ renderedTracks: [], tracks: [] })
}));

const KEY = 'test.score-document';

const adapter: ScoreDocumentAdapter = {
    findSample: id =>
        id === 'riff' ? { id: 'riff', fileName: 'riff.alphatex', color: 'red', source: { tex: '3.3.4' } } : undefined,
    defaultSampleId: 'riff',
    sessionKey: KEY
};

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** Mounts the hook in a fresh module instance, as a page load does. */
async function mountDocument(): Promise<{ current: () => ScoreDocumentState; unmount: () => void }> {
    vi.resetModules();
    const { useScoreDocument } = await import('../src/editor/use-score-document');
    let state: ScoreDocumentState | null = null;
    const Probe = () => {
        state = useScoreDocument(adapter);
        return null;
    };
    const root = createRoot(document.createElement('div'));
    await act(async () => {
        root.render(<Probe />);
    });
    return { current: () => state!, unmount: () => act(() => root.unmount()) };
}

describe('useScoreDocument session persistence', () => {
    beforeEach(() => sessionStorage.clear());
    afterEach(() => vi.clearAllMocks());

    it('reopens an edited alphaTex document after a reload', async () => {
        const first = await mountDocument();
        expect(first.current().text).toBe('3.3.4');
        await act(async () => first.current().setText('5.3.4'));
        first.unmount();

        const second = await mountDocument();
        const state = second.current();
        expect(state.document?.kind).toBe('tex');
        expect(state.document?.fileName).toBe('riff.alphatex');
        expect(state.text).toBe('5.3.4');
        expect(state.document?.kind === 'tex' && state.document.originalText).toBe('3.3.4');
        second.unmount();
    });

    it('forgets the document when a binary file is opened', async () => {
        const first = await mountDocument();
        await act(async () => first.current().openFile(new File([new Uint8Array([1, 2])], 'song.gp')));
        expect(sessionStorage.getItem(KEY)).toBeNull();
        first.unmount();
    });

    it('ignores unreadable entries', async () => {
        sessionStorage.setItem(KEY, '{"fileName": 3}');
        const page = await mountDocument();
        expect(page.current().text).toBe('3.3.4');
        page.unmount();
    });

    it('does not open a file whose read was superseded', async () => {
        const page = await mountDocument();
        const file = new File([new Uint8Array([1, 2])], 'superseded.gp');
        let complete!: (buffer: ArrayBuffer) => void;
        const reading = new Promise<ArrayBuffer>(resolve => { complete = resolve; });
        vi.spyOn(file, 'arrayBuffer').mockReturnValue(reading);
        const controller = new AbortController();
        await act(async () => {
            const opening = page.current().openFile(file, controller.signal);
            controller.abort();
            complete(new Uint8Array([1, 2]).buffer);
            await expect(opening).rejects.toMatchObject({ name: 'AbortError' });
        });
        expect(page.current().document?.fileName).toBe('riff.alphatex');
        page.unmount();
    });
});

describe('useScoreDocument initial tracks', () => {
    beforeEach(() => sessionStorage.clear());
    afterEach(() => vi.clearAllMocks());

    it('opens files and samples with the requested tracks, all of them by default', async () => {
        const page = await mountDocument();
        await act(async () =>
            page.current().openFile(new File([new Uint8Array([1, 2])], 'song.gp'), undefined, { tracks: [2, 0] })
        );
        expect(page.current().document?.initialTracks).toEqual([2, 0]);
        expect(controls.loadSource).toHaveBeenLastCalledWith(expect.objectContaining({ name: 'song.gp' }), {
            tracks: [2, 0]
        });

        await act(async () => page.current().openFile(new File([new Uint8Array([3])], 'other.gp')));
        expect(controls.loadSource).toHaveBeenLastCalledWith(expect.objectContaining({ name: 'other.gp' }), {
            tracks: 'all'
        });

        const sample = { id: 'solo', fileName: 'solo.gp', color: 'red', source: { url: '/solo.gp' } };
        await act(async () => page.current().openSample(sample, { tracks: [1] }));
        expect(controls.loadSource).toHaveBeenLastCalledWith({ url: '/solo.gp' }, { tracks: [1] });

        await act(async () =>
            page.current().openFile(new File(['3.3.4'], 'lick.alphatex'), undefined, { tracks: [0] })
        );
        expect(controls.loadTex).toHaveBeenLastCalledWith('3.3.4', expect.objectContaining({ tracks: [0] }));
        page.unmount();
    });
});
