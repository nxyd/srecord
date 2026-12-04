import * as assert from 'assert';
import { formatSize } from '../format';

describe('formatSize —— size label shown in the status bar', () => {

    it('below 1 KiB is shown in bytes, without decimals', () => {
        assert.strictEqual(formatSize(0), '0 B');
        assert.strictEqual(formatSize(1), '1 B');
        assert.strictEqual(formatSize(1023), '1023 B');
    });

    it('whole KiB / MiB do not show a trailing .00', () => {
        assert.strictEqual(formatSize(1024), '1 KB');
        assert.strictEqual(formatSize(1024 * 1024), '1 MB');
        assert.strictEqual(formatSize(1024 * 1024 * 1024), '1 GB');
    });

    it('fractional sizes use at most two decimals (the old code showed 1.46484375 KB)', () => {
        assert.strictEqual(formatSize(1500), '1.46 KB');
        assert.strictEqual(formatSize(1536), '1.5 KB');
        assert.strictEqual(formatSize(2 * 1024 * 1024 + 512 * 1024), '2.5 MB');
    });

    it('a size just under a boundary does not round up to 1024 of the unit below', () => {
        // 1048575 bytes is 1023.999 KB, which two decimals would print as "1024 KB" - a
        // number of KB that does not exist. It is stated in the unit above instead.
        assert.strictEqual(formatSize(1024 * 1024 - 1), '1 MB');
        assert.strictEqual(formatSize(1024 * 1024 * 1024 - 1), '1 GB');
        // Below the rounding threshold the smaller unit stays, with the decimals it has.
        assert.strictEqual(formatSize(1024 * 1024 - 6), '1023.99 KB');
        assert.strictEqual(formatSize(1024 - 1), '1023 B');
    });

    it('invalid input never shows NaN', () => {
        assert.strictEqual(formatSize(NaN), '0 B');
        assert.strictEqual(formatSize(-1), '0 B');
        assert.strictEqual(formatSize(Infinity), '0 B');
    });
});
