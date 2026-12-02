import { isRecord } from '../songsterr/shared';

/** What reopens the last document. */
export type LastDocumentContent =
    /** A sample of the demo, reopened by its id. */
    | { kind: 'sample'; id: string }
    /** A file in any format alphaTab imports. */
    | { kind: 'bytes'; bytes: Uint8Array; name: string }
    /** A score serialized with `JsonConverter.scoreToJson`, e.g. a URL import kept in memory. */
    | { kind: 'json'; json: string; name: string }
    | { kind: 'tex'; tex: string };

/** The document open when the page was left, kept so the next visit starts with it. */
export interface LastDocument {
    /** The progress key of the document, see `documentKey`. */
    key: string;
    fileName: string;
    /** CSS color of the document marker. */
    color: string;
    content: LastDocumentContent;
}

export interface LastDocumentStore {
    load(): Promise<LastDocument | null>;
    /** Replaces the stored document; on failure, the previous one is forgotten rather than reopened later. */
    save(document: LastDocument): Promise<void>;
}

const RECORD_VERSION = 1;

function isContent(value: unknown): value is LastDocumentContent {
    if (!isRecord(value)) {
        return false;
    }
    switch (value.kind) {
        case 'sample':
            return typeof value.id === 'string';
        case 'bytes':
            return value.bytes instanceof Uint8Array && typeof value.name === 'string';
        case 'json':
            return typeof value.json === 'string' && typeof value.name === 'string';
        case 'tex':
            return typeof value.tex === 'string';
        default:
            return false;
    }
}

/** The stored document of `value`, `null` for anything this version did not write. */
export function readLastDocument(value: unknown): LastDocument | null {
    if (
        !isRecord(value) ||
        value.version !== RECORD_VERSION ||
        typeof value.key !== 'string' ||
        typeof value.fileName !== 'string' ||
        typeof value.color !== 'string' ||
        !isContent(value.content)
    ) {
        return null;
    }
    return { key: value.key, fileName: value.fileName, color: value.color, content: value.content };
}

const DATABASE = 'alphatab-control-resume';
const STORE = 'documents';
const KEY = 'last';

/** Opens the database at its current version; `upgradeTo` adds the store to a database that lacks it. */
function openDatabase(upgradeTo?: number): Promise<IDBDatabase> {
    if (typeof indexedDB === 'undefined') {
        return Promise.reject(new Error('This browser cannot keep the last score.'));
    }
    return new Promise((resolve, reject) => {
        const request = upgradeTo === undefined ? indexedDB.open(DATABASE) : indexedDB.open(DATABASE, upgradeTo);
        let failed = false;
        request.onupgradeneeded = () => {
            if (!request.result.objectStoreNames.contains(STORE)) {
                request.result.createObjectStore(STORE);
            }
        };
        request.onblocked = () => {
            failed = true;
            reject(new Error('The last score storage is blocked by another tab.'));
        };
        request.onerror = () => {
            failed = true;
            reject(request.error ?? new Error('The last score storage could not be opened.'));
        };
        request.onsuccess = () => {
            const database = request.result;
            if (failed) {
                database.close();
            } else if (database.objectStoreNames.contains(STORE) || upgradeTo !== undefined) {
                resolve(database);
            } else {
                // Created elsewhere without the store, which only an upgrade can add.
                database.close();
                openDatabase(database.version + 1).then(resolve, reject);
            }
        };
    });
}

async function withStore<T>(mode: IDBTransactionMode, operation: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
    const database = await openDatabase();
    try {
        return await new Promise<T>((resolve, reject) => {
            const transaction = database.transaction(STORE, mode);
            const request = operation(transaction.objectStore(STORE));
            transaction.oncomplete = () => resolve(request.result);
            transaction.onabort = () =>
                reject(transaction.error ?? request.error ?? new Error('The last score could not be stored.'));
            transaction.onerror = () =>
                reject(transaction.error ?? request.error ?? new Error('The last score storage failed.'));
        });
    } finally {
        database.close();
    }
}

/** Keeps the last document in this origin's IndexedDB; file contents never leave the browser. */
export const browserLastDocumentStore: LastDocumentStore = {
    async load() {
        return readLastDocument(await withStore('readonly', store => store.get(KEY)));
    },
    async save(document) {
        try {
            await withStore('readwrite', store => store.put({ version: RECORD_VERSION, ...document }, KEY));
        } catch (error) {
            try {
                await withStore('readwrite', store => store.delete(KEY));
            } catch (cleanupError) {
                console.error('The previous last score could not be forgotten.', cleanupError);
            }
            throw error;
        }
    }
};
