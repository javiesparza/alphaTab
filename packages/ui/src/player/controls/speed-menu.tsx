import type React from 'react';
import { formatSpeed } from '../../state/format';
import { IconButton } from '../primitives/icon-button';
import { Menu, MenuChoice, MenuLabel } from '../primitives/menu';
import styles from './speed-menu.module.scss';

/** The speeds of the menu; 1 is the tempo of the score. */
const SPEEDS = [0.25, 0.5, 0.75, 1];

export interface SpeedMenuProps {
    /** The current playback speed, 1 = the tempo of the score. */
    value: number;
    onChange: (speed: number) => void;
}

/**
 * A button with the playback speed that opens a menu of practice speeds, 0.25× to 1×. The button is
 * highlighted while the speed is not 1; a speed set elsewhere, e.g. with a tempo slider, shows on
 * the button without a checked item. The menu opens upward, for a transport at the bottom of the player.
 */
export const SpeedMenu: React.FC<SpeedMenuProps> = ({ value, onChange }) => {
    const current = formatSpeed(value);
    return (
        <Menu
            side="top"
            align="end"
            trigger={props => (
                <IconButton label={`Playback speed: ${current}`} active={value !== 1} {...props}>
                    <span className={styles.value}>{current}</span>
                </IconButton>
            )}>
            {close => (
                <>
                    <MenuLabel>Playback speed</MenuLabel>
                    {SPEEDS.map(speed => (
                        <MenuChoice
                            key={speed}
                            checked={speed === value}
                            onSelect={() => {
                                close();
                                onChange(speed);
                            }}>
                            {formatSpeed(speed)}
                        </MenuChoice>
                    ))}
                </>
            )}
        </Menu>
    );
};
