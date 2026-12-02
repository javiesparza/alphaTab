import type {
    ScoreDocument,
    ScoreDocumentAdapter,
    ScoreLinkTarget,
    ScoreSample,
    ScoreSource
} from '@coderline/alphatab-ui';
import type { LastDocument, LastDocumentContent, LastDocumentStore } from './last-document';
import type { ScoreProgressStore } from './progress';

const KEY_PREFIX = /^(?:file|sample|url):/;

/**
 * The progress key of a local file. Files are told apart by name, so the same score opened from the folder, the
 * file picker or a drop continues where it was left.
 */
export function fileKey(fileName: string): string {
    return `file:${fileName}`;
}

/** The progress key of a sample. A document reopened from the last visit is a sample whose id is its key. */
export function sampleKey(id: string): string {
    return KEY_PREFIX.test(id) ? id : `sample:${id}`;
}

/** The key the progress of `document` is kept under. */
export function documentKey(document: ScoreDocument): string {
    if (document.kind === 'tex') {
        return document.sampleId !== undefined ? sampleKey(document.sampleId) : fileKey(document.fileName);
    }
    const link = document.link;
    if (link && 'sample' in link) {
        return sampleKey(link.sample);
    }
    if (link && 'url' in link) {
        return `url:${link.url}`;
    }
    return fileKey(document.fileName);
}

/**
 * What reopens `document` on the next visit. `null` when there is nothing new to keep: the document was reopened
 * from the last visit, or it is a URL that `base` cannot reopen.
 */
export function lastDocumentOf(document: ScoreDocument, text: string, base: ScoreDocumentAdapter): LastDocument | null {
    const link = document.kind === 'binary' ? document.link : null;
    const sampleId = document.kind === 'tex' ? document.sampleId : link && 'sample' in link ? link.sample : undefined;
    if (sampleId !== undefined && KEY_PREFIX.test(sampleId)) {
        return null;
    }
    const known = sampleId !== undefined && base.findSample(sampleId) !== undefined;
    let content: LastDocumentContent | null = null;
    if (document.kind === 'tex') {
        content =
            known && text === document.originalText ? { kind: 'sample', id: sampleId! } : { kind: 'tex', tex: text };
    } else if (known) {
        content = { kind: 'sample', id: sampleId! };
    } else if (document.source.bytes) {
        content = { kind: 'bytes', bytes: document.source.bytes, name: document.source.name ?? document.fileName };
    } else if (document.source.json !== undefined) {
        content = { kind: 'json', json: document.source.json, name: document.source.name ?? document.fileName };
    }
    return content && { key: documentKey(document), fileName: document.fileName, color: document.color, content };
}

function sourceOf(content: Exclude<LastDocumentContent, { kind: 'sample' }>): ScoreSource {
    switch (content.kind) {
        case 'bytes':
            return { bytes: content.bytes, name: content.name };
        case 'json':
            return { json: content.json, name: content.name };
        case 'tex':
            return { tex: content.tex };
    }
}

export interface ResumableDocumentsOptions {
    /** The documents of the demo; used when there is no last document. */
    base: ScoreDocumentAdapter;
    lastDocument: LastDocumentStore;
    progress: ScoreProgressStore;
}

/**
 * The documents of `base`, except that a page opens the document of the last visit, with the tracks it showed,
 * instead of the one `base` links to. Meant for documents without page links, such as `singleSampleDocuments`.
 * The last document is read once per adapter; keep it for the page's lifetime.
 */
export function resumableDocuments({ base, lastDocument, progress }: ResumableDocumentsOptions): ScoreDocumentAdapter {
    let resumed: ScoreSample | undefined;
    let target: Promise<ScoreLinkTarget | null> | undefined;
    const baseLink = () => base.readLink?.() ?? Promise.resolve(null);

    async function resume(): Promise<ScoreLinkTarget | null> {
        let last: LastDocument | null = null;
        try {
            last = await lastDocument.load();
        } catch (error) {
            console.warn('The score of the last visit could not be reopened.', error);
        }
        if (!last) {
            return baseLink();
        }
        const tracks = progress.get(last.key)?.tracks;
        if (last.content.kind === 'sample') {
            const id = last.content.id;
            if (!base.findSample(id)) {
                return baseLink();
            }
            if (tracks) {
                return { sample: id, tracks };
            }
            const link = await baseLink();
            return { sample: id, tracks: link && 'sample' in link && link.sample === id ? link.tracks : undefined };
        }
        resumed = { id: last.key, fileName: last.fileName, color: last.color, source: sourceOf(last.content) };
        return { sample: resumed.id, tracks };
    }

    return {
        findSample: id => (resumed && resumed.id === id ? resumed : base.findSample(id)),
        defaultSampleId: base.defaultSampleId,
        readLink: () => {
            target ??= resume();
            return target;
        },
        sessionKey: base.sessionKey
    };
}
