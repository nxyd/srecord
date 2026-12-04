import * as assert from 'assert';
import { SRecordLine } from '../srecLine';

// Address field length table, kept separately on the test side as a cross check
// of the implementation.
const ADDR_BYTES: { [rcType: number]: number } = {
    0x00: 2, 0x01: 2, 0x02: 3, 0x03: 4,
    0x05: 2, 0x06: 3,
    0x07: 4, 0x08: 3, 0x09: 2
};

const ALL_TYPES = [0x00, 0x01, 0x02, 0x03, 0x05, 0x06, 0x07, 0x08, 0x09];

function hex(byte: number): string {
    return ('00' + ((byte & 0xFF).toString(16))).substr(-2).toUpperCase();
}

// Build a legal record straight from the S-record specification.
function build(rcType: number, address: number, data: number[]): string {
    const addrBytes = ADDR_BYTES[rcType];
    const byteCount = 1 + addrBytes + data.length;
    let sum = byteCount;
    let res = 'S' + rcType + hex(byteCount);
    for (let i = addrBytes - 1; i >= 0; i--) {
        const b = (address >>> (i * 8)) & 0xFF;
        res += hex(b);
        sum += b;
    }
    for (const d of data) {
        res += hex(d);
        sum += d;
    }
    return res + hex((~sum) & 0xFF);
}

// Independent validator: does not reuse the code under test. Returns null when
// the line is legal, otherwise the reason why it is not.
function independentCheck(line: string): string | null {
    if (line.length < 4) { return 'too short'; }
    const startCode = line.charAt(0).toUpperCase();
    if (startCode !== 'S') { return 'first character is not S'; }
    const rcType = parseInt(line.charAt(1), 10);
    if (!Number.isFinite(rcType) || ADDR_BYTES[rcType] === undefined) { return 'unknown record type'; }
    const rest = line.substr(2);
    if (rest.length % 2 !== 0) { return 'odd number of characters'; }
    if (!/^[0-9A-Fa-f]+$/.test(rest)) { return 'contains non hexadecimal characters'; }

    const bytes: number[] = [];
    for (let i = 0; i < rest.length; i += 2) {
        bytes.push(parseInt(rest.substr(i, 2), 16));
    }
    const byteCount = bytes[0];
    if (line.length !== 4 + 2 * byteCount) {
        return `length ${line.length} does not match the ${4 + 2 * byteCount} required by byteCount`;
    }
    let sum = 0;
    for (let i = 0; i < bytes.length - 1; i++) {
        sum += bytes[i];
    }
    if (bytes[bytes.length - 1] !== ((~sum) & 0xFF)) {
        return `checksum should be ${hex((~sum) & 0xFF)}, found ${hex(bytes[bytes.length - 1])}`;
    }
    return null;
}

function randomBytes(count: number): number[] {
    const out: number[] = [];
    for (let i = 0; i < count; i++) {
        out.push(Math.floor(Math.random() * 256));
    }
    return out;
}

// Flip a single digit, to build a line whose header is intact but whose content
// is inconsistent.
function flipBit(line: string, charIndex: number): string {
    const c = line.charAt(charIndex);
    const map: { [c: string]: string } = {
        '0': '1', '1': '0', '2': '3', '3': '2', '4': '5', '5': '4',
        '6': '7', '7': '6', '8': '9', '9': '8', 'A': 'B', 'B': 'A',
        'C': 'D', 'D': 'C', 'E': 'F', 'F': 'E'
    };
    return line.substr(0, charIndex) + (map[c] || c) + line.substr(charIndex + 1);
}

describe('SRecordLine —— parsing legal records', () => {
    for (const rcType of ALL_TYPES) {
        it(`S${rcType}: a legal record is neither invalid nor broken, and toString restores it character by character`, () => {
            for (let len = 0; len <= 20; len++) {
                const line = build(rcType, 0x12345678 >>> (4 - ADDR_BYTES[rcType]) * 8, randomBytes(len));
                assert.strictEqual(independentCheck(line), null, `the record built by the helper is not legal: ${line}`);

                const rec = new SRecordLine(line);
                assert.strictEqual(rec.isInvalid(), false, `reported invalid: ${line}`);
                assert.strictEqual(rec.isBroken(), false, `reported broken: ${line}`);
                assert.strictEqual(rec.size(), ADDR_BYTES[rcType] === undefined ? 0 : (rcType >= 1 && rcType <= 3 ? len : 0),
                    `size() is wrong: ${line}`);
                rec.repair();
                assert.strictEqual(rec.toString(), line, `toString did not restore the line: ${line}`);
            }
        });
    }

    it('the S5 record count field must stay in data (historical bug: dropped as zero length data)', () => {
        const line = 'S50500000003F7';
        const rec = new SRecordLine(line);
        assert.strictEqual(rec.isInvalid(), false);
        assert.strictEqual(rec.isBroken(), false);
        assert.strictEqual(rec.isCount(), true);
        assert.strictEqual(rec.nbData, 2);
        assert.deepStrictEqual(rec.data, [0x00, 0x03]);
        assert.strictEqual(rec.toString(), line);
    });

    it('the S6 record count field must stay in data', () => {
        const line = 'S607000000000003F5';
        const rec = new SRecordLine(line);
        assert.strictEqual(rec.isInvalid(), false);
        assert.strictEqual(rec.isBroken(), false);
        assert.strictEqual(rec.isCount(), true);
        assert.strictEqual(rec.nbData, 3);
        assert.deepStrictEqual(rec.data, [0x00, 0x00, 0x03]);
        assert.strictEqual(rec.toString(), line);
    });

    it('an empty line is neither invalid nor broken', () => {
        const rec = new SRecordLine('');
        assert.strictEqual(rec.isInvalid(), false);
        assert.strictEqual(rec.isBroken(), false);
    });

    it('address ↔ character position conversion is self consistent for S1/S2/S3', () => {
        for (const rcType of [0x01, 0x02, 0x03]) {
            const line = build(rcType, 0x1000, randomBytes(16));
            const rec = new SRecordLine(line);
            for (let i = 0; i < 16; i++) {
                const ch = rec.addressToChar(0x1000 + i);
                assert.ok(ch > 0, `${line}: addressToChar returned ${ch}`);
                assert.strictEqual(rec.charToAddress(ch), 0x1000 + i, `${line}: charToAddress failed at position ${ch}`);
            }
            assert.strictEqual(rec.charToAddress(0), -1, 'no data address should be parsed out of the header');
        }
    });
});

describe('SRecordLine —— invalid lines are never rewritten', () => {
    const invalidLines = [
        'S11300002547CD28000102030405Z60708090A64', // non hexadecimal character in the data
        'S10D00002547CD28000102030405ZZ',           // non hexadecimal character in the checksum
        'S007000043445233GG',
        'S505000000Z3F7',                            // non hexadecimal character in the S5 count field
        'S324000000002547CD28000102030405060708090A0B0C0D0E0F101112131415161718191AZZ',
        'S1ZZ00002547CD2800010203040587',            // non hexadecimal character in byteCount
        'S11300ZZ000102030405060708090A0B64',        // non hexadecimal character in the address
        'SXXXXXXXXXX',
        'S4',                                        // S4 is undefined
        'Hello, world',
        'S903'                                       // nothing at all after the header
    ];

    for (const line of invalidLines) {
        it(`"${line}" is invalid, not broken, and repair refuses to run`, () => {
            const rec = new SRecordLine(line);
            assert.strictEqual(rec.isInvalid(), true, 'should be reported as an invalid line');
            assert.strictEqual(rec.isBroken(), false, 'an invalid line must not enter the repair path');
            const emittedBefore = rec.toString();
            assert.strictEqual(rec.repair(), false, 'repair must refuse');
            // What protects the file is the refusal, not the rendering: a record that
            // cannot be read has no usable fields, so its toString() is garbage by design
            // and testing that text proves nothing. A refused repair must leave the record
            // exactly as it was, because the caller writes only what repair() accepted.
            assert.strictEqual(rec.toString(), emittedBefore,
                'a refused repair must not change the record in place');
        });
    }
});

describe('SRecordLine —— a repaired line must be self consistent', () => {
    it('extra bytes appended after byteCount: detected and trimmed back to the record', () => {
        for (const rcType of ALL_TYPES) {
            const line = build(rcType, 0x0000, randomBytes(12));
            const dirty = line + 'FFFF';
            const rec = new SRecordLine(dirty);
            assert.strictEqual(rec.isInvalid(), false, `extra bytes were misread as invalid: ${dirty}`);
            assert.strictEqual(rec.isBroken(), true, 'extra bytes were not detected');
            assert.strictEqual(rec.repair(), true);
            assert.strictEqual(rec.toString(), line, 'not trimmed back to the record');
        }
    });

    it('a corrupted checksum: recomputed and restored exactly', () => {
        for (const rcType of ALL_TYPES) {
            for (let i = 0; i < 20; i++) {
                const line = build(rcType, 0x0100, randomBytes(i));
                const dirty = flipBit(line, line.length - 2);
                if (dirty === line) { continue; }
                assert.notStrictEqual(independentCheck(dirty), null, 'the deliberately dirty line turned out legal');
                const rec = new SRecordLine(dirty);
                assert.strictEqual(rec.isBroken(), true, `checksum error not detected: ${dirty}`);
                rec.repair();
                assert.strictEqual(rec.toString(), line, 'not restored exactly');
                assert.strictEqual(independentCheck(rec.toString()), null);
            }
        }
    });

    it('a truncated line (missing data): zero padded as documented, output consistent with its own byteCount', () => {
        for (const rcType of ALL_TYPES) {
            const line = build(rcType, 0x0200, randomBytes(10));
            const short = line.substr(0, line.length - 6);
            const rec = new SRecordLine(short);
            assert.strictEqual(rec.isInvalid(), false, `truncation was misread as invalid: ${short}`);
            assert.strictEqual(rec.isBroken(), true, 'truncation not detected');
            rec.repair();
            const out = rec.toString();
            assert.strictEqual(independentCheck(out), null, `repaired line is not self consistent: ${out} —— ${independentCheck(out)}`);
        }
    });

    it('repair is idempotent: a second repair changes nothing', () => {
        for (const rcType of ALL_TYPES) {
            const line = build(rcType, 0x0300, randomBytes(8));
            const dirty = flipBit(line, line.length - 1) + '00';
            const rec = new SRecordLine(dirty);
            assert.strictEqual(rec.isBroken(), true);
            rec.repair();
            const once = rec.toString();
            const again = new SRecordLine(once);
            assert.strictEqual(again.isBroken(), false, `still reported broken after repair: ${once}`);
            assert.strictEqual(again.toString(), once, 'repair is not idempotent');
        }
    });

    it('many random legal records: repair never rewrites a single one', () => {
        for (const rcType of ALL_TYPES) {
            for (let i = 0; i < 200; i++) {
                const line = build(rcType, Math.floor(Math.random() * 0x10000), randomBytes(Math.floor(Math.random() * 24)));
                const rec = new SRecordLine(line);
                assert.strictEqual(rec.isBroken(), false, `legal record reported broken: ${line}`);
                rec.repair();
                assert.strictEqual(rec.toString(), line, `repair rewrote a legal record: ${line}`);
            }
        }
    });

    it('a random flipped hexadecimal digit: the repaired output is legal, self consistent and free of NaN', () => {
        for (const rcType of ALL_TYPES) {
            for (let i = 0; i < 150; i++) {
                const line = build(rcType, Math.floor(Math.random() * 0xFFFF), randomBytes(1 + Math.floor(Math.random() * 16)));
                const pos = 2 + Math.floor(Math.random() * (line.length - 2));
                const dirty = flipBit(line, pos);
                if (dirty === line) { continue; }

                const rec = new SRecordLine(dirty);
                if (rec.isInvalid()) {
                    assert.strictEqual(rec.repair(), false, 'an invalid line was repaired');
                    continue;
                }
                if (!rec.isBroken()) { continue; }

                rec.repair();
                const out = rec.toString();
                assert.ok(!/NaN/.test(out), `repaired output contains NaN: ${out}`);
                assert.strictEqual(independentCheck(out), null, `repaired output is not legal: ${out} —— ${independentCheck(out)}`);
            }
        }
    });
});

describe('SRecordLine —— regression: real samples from GitHub issue #8', () => {
    // Taken from tests/test_#8.s19: S3 records with byteCount 0x25 (4 address
    // bytes + 32 data bytes).
    const fixture = [
        'S32570000000010000000000000000000000000000000000000000000000000000000000000069',
        'S32580000000010000000000000000000000000000000000000000000000000000000000000059'
    ];

    for (const line of fixture) {
        it(`${line} is legal, untouched by repair, all 32 data bytes preserved`, () => {
            assert.strictEqual(independentCheck(line), null, 'the sample file itself is not legal');
            const rec = new SRecordLine(line);
            assert.strictEqual(rec.isInvalid(), false);
            assert.strictEqual(rec.isBroken(), false);
            assert.strictEqual(rec.repair(), true);
            assert.strictEqual(rec.toString(), line, 'repair changed a legal record');
            assert.strictEqual(rec.nbData, 32);
            assert.strictEqual(rec.data.length, 32);
            assert.strictEqual(rec.size(), 32);
        });
    }
});

describe('SRecordLine —— addresses map only to bytes really present on the line', () => {
    // Declares byteCount 0x0D: 2 address bytes + 10 data bytes + checksum, so it
    // should be 30 characters long. It is 20 characters and carries 6 data bytes.
    const truncated = 'S10D00002547CD280001';
    const legal = build(0x01, 0x0000,
        [0x25, 0x47, 0xCD, 0x28, 0x00, 0x01, 0x02, 0x03, 0x04, 0x05]);
    const s3 = 'S32580000000010000000000000000000000000000000000000000000000000000000000000059';

    it('a truncated record declares 10 data bytes but carries 6', () => {
        const rec = new SRecordLine(truncated);
        assert.strictEqual(rec.isInvalid(), false, 'repairable, so not invalid');
        assert.strictEqual(rec.isBroken(), true);
        assert.strictEqual(rec.nbData, 10);
        assert.strictEqual(rec.data.length, 6);
    });

    it('a truncated record: a byte it does not carry is not locatable', () => {
        const rec = new SRecordLine(truncated);
        assert.strictEqual(rec.addressToChar(5), 18, 'the last byte on the line stays found');
        assert.strictEqual(rec.addressToChar(6), -1, 'byte 6 is declared but absent');
        assert.strictEqual(rec.addressToChar(9), -1, 'byte 9 is declared but absent');
    });

    it('no record ever maps an address past the end of its own line', () => {
        // VS Code does not clamp an assigned position, so an out-of-line character
        // would leave Find putting the cursor in the void.
        for (const line of [truncated, legal, s3]) {
            const rec = new SRecordLine(line);
            for (let addr = 0; addr <= 0x200; addr++) {
                const ch = rec.addressToChar(addr);
                if (ch >= 0) {
                    assert.ok(ch + 1 <= line.length,
                        `0x${addr.toString(16)} mapped to character ${ch} of a ${line.length} character line`);
                }
            }
        }
    });

    it('a legal record is unaffected: every data byte still maps and round-trips', () => {
        assert.strictEqual(independentCheck(legal), null, 'the fixture itself must be legal');
        const rec = new SRecordLine(legal);
        assert.strictEqual(rec.isBroken(), false);
        for (let i = 0; i < 10; i++) {
            const ch = rec.addressToChar(i);
            assert.ok(ch >= 0 && ch + 1 <= legal.length, `byte ${i} mapped to ${ch}`);
            assert.strictEqual(rec.charToAddress(ch), i, `round trip failed for byte ${i}`);
        }
        assert.strictEqual(rec.addressToChar(10), -1, 'one past the last data byte');
    });

    it('a 32-bit address record keeps its full range mappable', () => {
        const rec = new SRecordLine(s3);
        assert.strictEqual(rec.isBroken(), false);
        assert.strictEqual(rec.addressToChar(0x80000000), 12);
        assert.strictEqual(rec.addressToChar(0x8000001F), 74, 'the 32nd byte of the record');
        assert.strictEqual(rec.addressToChar(0x80000020), -1, 'one past the last data byte');
    });
});

describe('SRecordLine —— reading is case tolerant, writing is uppercase', () => {
    const UPPER_S1 = 'S10D00002547CD2800010203040582';
    const LOWER_S1 = UPPER_S1.toLowerCase();
    const LOWER_S0 = 'S007000043445233EC'.toLowerCase();
    const LOWER_S5 = 'S50500000001F9'.toLowerCase();
    const LOWER_S9 = 'S9030000FC'.toLowerCase();

    it('a fully lowercase record is neither invalid nor broken', () => {
        for (const line of [LOWER_S1, LOWER_S0, LOWER_S5, LOWER_S9]) {
            const rec = new SRecordLine(line);
            assert.strictEqual(rec.isInvalid(), false, `${line} must not be reported invalid`);
            assert.strictEqual(rec.isBroken(), false, `${line} must not be reported broken`);
            assert.strictEqual(independentCheck(line), null, `${line} is legal apart from its case`);
        }
    });

    it('a lowercase record parses to exactly the same fields as its uppercase twin', () => {
        const lower = new SRecordLine(LOWER_S1);
        const upper = new SRecordLine(UPPER_S1);
        assert.strictEqual(lower.rcType, upper.rcType);
        assert.strictEqual(lower.byteCount, upper.byteCount);
        assert.strictEqual(lower.address, upper.address);
        assert.deepStrictEqual(lower.data, upper.data);
        assert.strictEqual(lower.checksum, upper.checksum);
        assert.strictEqual(lower.size(), upper.size());
        assert.strictEqual(lower.isData(), true);
    });

    it('addresses of a lowercase record are locatable just the same', () => {
        const rec = new SRecordLine(LOWER_S1);
        assert.strictEqual(rec.addressToChar(0), 8, 'the first data byte starts after S1, count and address');
        assert.strictEqual(rec.addressToChar(9), 26, 'the last of the 10 data bytes');
        assert.strictEqual(rec.charToAddress(8), 0);
        assert.strictEqual(rec.addressToChar(10), -1, 'one past the last data byte');
    });

    it('repairing a lowercase record writes it back in uppercase', () => {
        const brokenLower = LOWER_S1.substring(0, LOWER_S1.length - 2) + '87';
        const rec = new SRecordLine(brokenLower);
        assert.strictEqual(rec.isInvalid(), false);
        assert.strictEqual(rec.isBroken(), true, 'the checksum of the fixture is wrong on purpose');
        assert.strictEqual(rec.repair(), true);
        assert.strictEqual(rec.toString(), UPPER_S1, 'repair normalises the case as well');
        assert.strictEqual(independentCheck(rec.toString()), null);
    });

    it('mixed case, which some tools produce, is accepted', () => {
        const mixed = 'S10d00002547Cd2800010203040582';
        const rec = new SRecordLine(mixed);
        assert.strictEqual(rec.isInvalid(), false);
        assert.strictEqual(rec.isBroken(), false);
        assert.deepStrictEqual(rec.data, new SRecordLine(UPPER_S1).data);
    });

    it('a start code that is neither S nor s stays invalid', () => {
        const notRecords = ['X10D00002547CD2800010203040582', LOWER_S1.replace('s', 'x'),
            '510D00002547CD2800010203040582', 'S40D00002547CD2800010203040582'];
        for (const line of notRecords) {
            assert.strictEqual(new SRecordLine(line).isInvalid(), true, `${line} must stay invalid`);
        }
    });

    it('a whole lowercase file is no longer reported as one invalid line per record', () => {
        const file = [LOWER_S0, LOWER_S1, LOWER_S5, LOWER_S9];
        const invalid = file.filter((line) => new SRecordLine(line).isInvalid());
        assert.deepStrictEqual(invalid, [], 'no record of a lowercase file may be reported invalid');
    });
});
