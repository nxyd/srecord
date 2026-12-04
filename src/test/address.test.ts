import * as assert from 'assert';
import { parseAddress } from '../address';

describe('parseAddress —— the status bar and the messages use hexadecimal, so parse hexadecimal', () => {
    const accepted: Array<[string, number]> = [
        ['0x1000', 0x1000],
        ['0X1000', 0x1000],
        ['0x0', 0],
        ['0', 0],
        ['0xFFFFFFFF', 0xFFFFFFFF],
        ['0x1a0fF', 0x1A0FF],
        ['  0x10  ', 0x10],
        ['1a0', 0x1A0],     // the old parseInt('1a0') returned 1 —— a silent jump to the wrong address
        ['1e3', 0x1E3],     // the old parseInt('1e3') returned 1
        ['FFF', 0xFFF],
        ['1e', 0x1E],       // valid hexadecimal, not scientific notation
        ['0b11', 0x0B11]    // valid hexadecimal, not a binary literal
    ];

    for (const pair of accepted) {
        it(`"${pair[0]}" → 0x${pair[1].toString(16)}`, () => {
            assert.strictEqual(parseAddress(pair[0]), pair[1]);
        });
    }

    const rejected = ['', '   ', '0x', '0X', 'abcg', '12.5', '-1', '0x-1',
        '0x123456789', '1234567890', 'hello', '0x1 0', '+10', '٣'];

    for (const input of rejected) {
        it(`"${input}" is a format error (returns undefined)`, () => {
            assert.strictEqual(parseAddress(input), undefined);
        });
    }
});
