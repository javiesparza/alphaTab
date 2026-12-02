import { useAlphaTabApi } from '@coderline/alphatab-react';
import {
    localStoragePreferences,
    type OpenDocumentOptions,
    type PreferencesStorage,
    type ScoreDocumentAdapter,
    type ScoreDocumentState,
    type ScoreSample,
    usePlayerControls
} from '@coderline/alphatab-ui';
import { useCallback, useEffect, useRef } from 'react';
import { documentKey, fileKey, lastDocumentOf, resumableDocuments, sampleKey } from './documents';
import { browserLastDocumentStore, type LastDocumentStore } from './last-document';
import { ScoreProgressStore } from './progress';
import { ScoreProgressTracker } from './progress-tracker';

/** Where a demo keeps the progress of its scores and the document of the last visit. */
export interface ScoreResume {
    /** For `useScoreDocument`: opens the document of the last visit instead of the default one. */
    readonly documents: ScoreDocumentAdapter;
    /** The demo's own documents. */
    readonly base: ScoreDocumentAdapter;
    readonly progress: ScoreProgressStore;
    readonly lastDocument: LastDocumentStore;
}

export interface ScoreResumeOptions {
    /** Keeps the progress of every score; `localStorage` by default. */
    storage?: PreferencesStorage;
    /** Keeps the last document; this origin's IndexedDB by default. */
    lastDocument?: LastDocumentStore;
}

/** Resuming for the documents of `base`; create it once per page, like the documents themselves. */
export function createScoreResume(base: ScoreDocumentAdapter, options: ScoreResumeOptions = {}): ScoreResume {
    const progress = new ScoreProgressStore(options.storage ?? localStoragePreferences);
    const lastDocument = options.lastDocument ?? browserLastDocumentStore;
    return { base, progress, lastDocument, documents: resumableDocuments({ base, lastDocument, progress }) };
}

/**
 * Continues each score where it was left and the next visit with the score that was open. The returned document
 * state opens files and samples with the tracks they showed last; a loaded score returns to its playback position,
 * and the open document is kept for the next visit. `doc` must come from `useScoreDocument(resume.documents)`
 * inside the same `<PlayerProvider>`.
 */
export function useScoreResume(doc: ScoreDocumentState, resume: ScoreResume): ScoreDocumentState {
    const api = useAlphaTabApi();
    const controls = usePlayerControls();
    const latest = useRef(doc);
    latest.current = doc;
    const tracker = useRef<ScoreProgressTracker | null>(null);
    const keptDocumentId = useRef<number | null>(null);

    useEffect(() => {
        if (!api || !controls) {
            return;
        }
        const created = new ScoreProgressTracker(api, {
            progress: resume.progress,
            documentKey: () => {
                const open = latest.current.document;
                return open ? documentKey(open) : null;
            },
            seek: tick => controls.seekToTick(tick),
            onScoreLoaded: () => {
                const { document, text } = latest.current;
                if (!document || keptDocumentId.current === document.id) {
                    return;
                }
                keptDocumentId.current = document.id;
                const last = lastDocumentOf(document, text, resume.base);
                if (last) {
                    resume.lastDocument.save(last).catch((error: unknown) => {
                        console.warn('The open score could not be kept for the next visit.', error);
                    });
                }
            }
        });
        tracker.current = created;
        const detach = created.attach();
        return () => {
            detach();
            if (tracker.current === created) {
                tracker.current = null;
            }
        };
    }, [api, controls, resume]);

    // A document that does not load leaves the current score in place.
    const failed = doc.loadError !== null || doc.texResult?.rendered === false;
    useEffect(() => {
        if (failed) {
            tracker.current?.cancelOpen();
        }
    }, [failed]);

    const { openFile: openDocumentFile, openSample: openDocumentSample } = doc;
    const openFile = useCallback(
        async (file: File, signal?: AbortSignal, options?: OpenDocumentOptions) => {
            tracker.current?.beginOpen();
            try {
                await openDocumentFile(file, signal, {
                    ...options,
                    tracks: options?.tracks ?? resume.progress.get(fileKey(file.name))?.tracks
                });
            } catch (error) {
                tracker.current?.cancelOpen();
                throw error;
            }
        },
        [openDocumentFile, resume]
    );
    const openSample = useCallback(
        (sample: ScoreSample, options?: OpenDocumentOptions) => {
            tracker.current?.beginOpen();
            openDocumentSample(sample, {
                ...options,
                tracks: options?.tracks ?? resume.progress.get(sampleKey(sample.id))?.tracks
            });
        },
        [openDocumentSample, resume]
    );

    return { ...doc, openFile, openSample };
}
