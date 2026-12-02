import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SpeedMenu } from '../src/player/controls/speed-menu';
import { Transport } from '../src/player/controls/transport';
import { formatSpeed } from '../src/state/format';
import { createMemoryPreferences, PlaybackPreferencesStore } from '../src/state/playback/preferences';
import { PlayerStore } from '../src/state/store';
import { asApi, createFakeApi, type FakeApi } from './fake-api';

const player = vi.hoisted(() => ({ store: null as PlayerStore | null }));

vi.mock('../src/player/PlayerProvider', async () => {
    const { useSyncExternalStore } = await import('react');
    return {
        usePlayerControls: () => player.store,
        usePlayerState: () => useSyncExternalStore(player.store!.subscribe, player.store!.getSnapshot)
    };
});

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
});

afterEach(() => {
    act(() => root.unmount());
    host.remove();
    player.store?.destroy();
    player.store = null;
    vi.unstubAllGlobals();
});

const speedButton = () => host.querySelector<HTMLButtonElement>('button[aria-label^="Playback speed"]')!;
const choices = () => [...host.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]')];
const choice = (label: string) => choices().find(c => c.textContent === label)!;
const click = (el: HTMLElement) => act(() => el.click());

describe('formatSpeed', () => {
    it('writes the factor with at most two decimals', () => {
        expect([0.25, 0.5, 1, 1.5, 1.35, 1 / 3].map(formatSpeed)).toEqual([
            '0.25×',
            '0.5×',
            '1×',
            '1.5×',
            '1.35×',
            '0.33×'
        ]);
    });
});

describe('SpeedMenu', () => {
    const onChange = vi.fn();
    afterEach(() => onChange.mockReset());

    function mount(value: number) {
        act(() => root.render(<SpeedMenu value={value} onChange={onChange} />));
    }

    it('shows the current speed on the button', () => {
        mount(1);
        expect(speedButton().textContent).toBe('1×');
        expect(speedButton().getAttribute('aria-label')).toBe('Playback speed: 1×');
        expect(speedButton().getAttribute('aria-expanded')).toBe('false');
    });

    it('offers 0.25×, 0.5×, 0.75× and 1×, opening on the current speed', () => {
        mount(0.5);
        click(speedButton());
        expect(choices().map(c => c.textContent)).toEqual(['0.25×', '0.5×', '0.75×', '1×']);
        expect(choices().map(c => c.getAttribute('aria-checked'))).toEqual(['false', 'true', 'false', 'false']);
        expect(document.activeElement).toBe(choice('0.5×'));
    });

    it('reports the chosen speed and closes', () => {
        mount(1);
        click(speedButton());
        click(choice('0.75×'));
        expect(onChange.mock.calls).toEqual([[0.75]]);
        expect(host.querySelector('[role="menu"]')).toBeNull();
        expect(speedButton().getAttribute('aria-expanded')).toBe('false');
    });

    it('shows a speed set elsewhere without checking a choice', () => {
        mount(1.35);
        expect(speedButton().textContent).toBe('1.35×');
        click(speedButton());
        expect(choices().filter(c => c.getAttribute('aria-checked') === 'true')).toEqual([]);
        expect(document.activeElement).toBe(choice('0.25×'));
    });
});

describe('Transport', () => {
    let api: FakeApi;

    beforeEach(() => {
        vi.stubGlobal(
            'ResizeObserver',
            class {
                public observe() {}
                public disconnect() {}
            }
        );
        api = createFakeApi();
        player.store = new PlayerStore(asApi(api), {
            base: { theme: 'light', fonts: 'default', suppliedSoundFont: false },
            playback: {
                fixedSource: true,
                ownSoundFont: true,
                soundFonts: null,
                preferences: new PlaybackPreferencesStore(createMemoryPreferences(), null)
            }
        });
    });

    it('sets the playback speed with the button next to Loop', () => {
        act(() => root.render(<Transport />));
        const loop = host.querySelector<HTMLButtonElement>('button[aria-label^="Loop"]')!;
        expect(loop.nextElementSibling?.contains(speedButton())).toBe(true);
        expect(speedButton().textContent).toBe('1×');

        click(speedButton());
        click(choice('0.5×'));
        expect(asApi(api).playbackSpeed).toBe(0.5);
        expect(player.store!.getSnapshot().view.playbackSpeed).toBe(0.5);
        expect(speedButton().textContent).toBe('0.5×');

        click(speedButton());
        click(choice('1×'));
        expect(asApi(api).playbackSpeed).toBe(1);
        expect(speedButton().textContent).toBe('1×');
    });
});
