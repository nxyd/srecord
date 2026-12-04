import * as assert from 'assert';
import { SRecordLine, SRecordIssue } from '../srecLine';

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

    it('an empty line is no record either: the exemption belongs to the document', () => {
        const rec = new SRecordLine('');
        assert.strictEqual(rec.isEmpty(), true);
        assert.strictEqual(rec.isInvalid(), true, 'a line holding nothing is not a record');
        assert.strictEqual(rec.isBroken(), false, 'there is nothing on it to repair');
        assert.strictEqual(rec.repair(), false, 'repair has to refuse it');
        // Whether it is reported depends on where it sits: only the last line of a
        // document is spared. That rule lives in the document layer and is tested there
        // (SRecordLineCache.isInvalidAt, SRecordDocument._refreshMarkers).
    });

    // The boundary is the format's own. Measured with GNU binutils (objcopy 2.36.1 and
    // 2.30 reading a file binutils had written itself, both versions agreeing): a line
    // of only whitespace is rejected, a record followed by a space is rejected, and a
    // blank line is tolerated only after the last record.
    it('a line of only whitespace is invalid, and repair refuses to touch it', () => {
        for (const line of [' ', '\t', ' \t ', '\u00a0']) {
            const rec = new SRecordLine(line);
            assert.strictEqual(rec.isInvalid(), true, `only whitespace is no record: ${JSON.stringify(line)}`);
            assert.strictEqual(rec.isBroken(), false, `nothing on such a line can be repaired: ${JSON.stringify(line)}`);
            assert.strictEqual(rec.repair(), false, `repair must refuse such a line: ${JSON.stringify(line)}`);
        }
    });

    it('whitespace glued to a record is repairable junk, whitespace in front of it is no record', () => {
        // A record exactly as objcopy writes it, so the reference line is not ours.
        const line = 'S11300000102030405060708090A0B0C0D0E0F1064';
        assert.strictEqual(new SRecordLine(line).isInvalid(), false, 'the reference line must be a record');

        const trailing = new SRecordLine(line + '  ');
        assert.strictEqual(trailing.isInvalid(), false, 'trailing spaces still leave a record to repair');
        assert.strictEqual(trailing.isBroken(), true, 'trailing spaces are junk the format rejects');
        assert.strictEqual(trailing.repair(), true, 'repair has to accept the line');
        assert.strictEqual(trailing.toString(), line, 'repair writes the line back the way the format wants it');

        assert.strictEqual(new SRecordLine(' ' + line).isInvalid(), true, 'a leading space is no record at all');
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

describe('SRecordLine —— the hexadecimal fields are case tolerant, the start code is not', () => {
    const UPPER_S1 = 'S10D00002547CD2800010203040582';
    const LOWER_S1 = UPPER_S1.toLowerCase();
    const LOWER_S0 = 'S007000043445233EC'.toLowerCase();
    const LOWER_S5 = 'S50500000001F9'.toLowerCase();
    const LOWER_S9 = 'S9030000FC'.toLowerCase();

    it('a lowercase start code is broken, not invalid, so that repair can fix it', () => {
        for (const line of [LOWER_S1, LOWER_S0, LOWER_S5, LOWER_S9]) {
            const rec = new SRecordLine(line);
            assert.strictEqual(rec.isInvalid(), false, `${line} is a record, so it is not invalid`);
            assert.strictEqual(rec.isBroken(), true, `${line} must be repairable`);
            assert.strictEqual(independentCheck(line), null, `${line} is legal apart from its case`);
        }
    });

    it('repairing a lowercase record writes it back in uppercase', () => {
        const rec = new SRecordLine(LOWER_S1);
        assert.strictEqual(rec.isBroken(), true);
        assert.strictEqual(rec.repair(), true);
        assert.strictEqual(rec.toString(), UPPER_S1, 'repair normalises the case as well');
        assert.strictEqual(independentCheck(rec.toString()), null);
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

    it('lowercase hexadecimal digits under an uppercase start code are accepted', () => {
        // Measured: GNU binutils 2.30 and 2.36.1 both read lowercase digits, so only the
        // start code has to be the uppercase "S" the format is documented with.
        const mixed = 'S10d00002547Cd2800010203040582';
        const hexLower = 'S' + UPPER_S1.slice(1).toLowerCase();
        for (const line of [mixed, hexLower]) {
            const rec = new SRecordLine(line);
            assert.strictEqual(rec.isInvalid(), false, `${line} must not be invalid`);
            assert.strictEqual(rec.isBroken(), false, `${line} must not be broken`);
            assert.strictEqual(rec.issue(), undefined, `${line} has nothing to report`);
            assert.deepStrictEqual(rec.data, new SRecordLine(UPPER_S1).data);
        }
    });

    it('a start code that is neither S nor s stays invalid', () => {
        const notRecords = ['X10D00002547CD2800010203040582', LOWER_S1.replace('s', 'x'),
            '510D00002547CD2800010203040582', 'S40D00002547CD2800010203040582'];
        for (const line of notRecords) {
            assert.strictEqual(new SRecordLine(line).isInvalid(), true, `${line} must stay invalid`);
        }
    });

    it('a whole lowercase file is reported line by line, and repair writes it in uppercase', () => {
        const file = [LOWER_S0, LOWER_S1, LOWER_S5, LOWER_S9];
        const invalid = file.filter((line) => new SRecordLine(line).isInvalid());
        assert.deepStrictEqual(invalid, [], 'no record of a lowercase file is invalid');
        const reported = file.filter((line) => new SRecordLine(line).issue() !== undefined);
        assert.deepStrictEqual(reported, file, 'every line of a lowercase file is reported');
        const repaired = file.map((line) => {
            const rec = new SRecordLine(line);
            assert.strictEqual(rec.repair(), true);
            return rec.toString();
        });
        assert.deepStrictEqual(repaired, file.map((line) => line.toUpperCase()));
    });
});

describe('SRecordLine —— what it says about a line that is wrong', () => {
    // A record exactly as GNU binutils writes it (objcopy), so the shapes below are
    // built from what the format really produces and not from a hand written example.
    const REC = 'S11300000102030405060708090A0B0C0D0E0F1064';

    // Every wrong shape the extension can meet, with the one report it has to get:
    // the words, whether it is a warning, and the characters of the line it points at.
    // The characters are the half of the contract that makes the report useful: a line
    // is underlined where the trouble is, not everywhere.
    const REPORTS: [string, string, boolean, number, number][] = [
        ['', 'no record on this line', false, 0, 0],
        ['   ', 'only whitespace on this line', false, 0, 3],
        ['\t', 'only whitespace on this line', false, 0, 1],
        [' \u00a0', 'only whitespace on this line', false, 0, 2],
        [' ' + REC, 'a record cannot start with whitespace', false, 0, 1],
        ['HELLO', 'does not start with S', false, 0, 1],
        ['S', 'no byte count on this line', false, 0, 1],
        ['S1', 'no byte count on this line', false, 0, 2],
        ['S11', 'no byte count on this line', false, 2, 3],
        ['S4030000FC', 'record type "S4" is not supported', false, 0, 2],
        ['SX030000FC', 'unknown record type "SX"', false, 0, 2],
        ['XY', 'does not start with S', false, 0, 1],
        ['S1ZZ00000102030405060708090A0B0C0D0E0F64', 'byte count is not hexadecimal', false, 2, 4],
        ['S113ZZ000102030405060708090A0B0C0D0E0F64', 'address is not hexadecimal', false, 4, 6],
        ['S11300ZZ0102030405060708090A0B0C0D0E0F64', 'address is not hexadecimal', false, 6, 8],
        ['S11300000102ZZ0405060708090A0B0C0D0E0F64', 'data is not hexadecimal', false, 12, 14],
        ['S11300000102030405060708090A0B0C0D0E0F10ZZ', 'checksum is not hexadecimal', false, 40, 42],
        // Two unreadable bytes in one line: the report is about the one that comes first,
        // because that is the byte the parser was reading when the line stopped making sense.
        ['S1ZZ0000ZZ0000', 'byte count is not hexadecimal', false, 2, 4],
        ['S105ZZ00ZZ0000', 'address is not hexadecimal', false, 4, 6],
        ['S1130000ZZ0405ZZ', 'data is not hexadecimal', false, 8, 10],
        ['S1020000', 'the byte count leaves no room for a checksum', false, 2, 4],
        ['S203000000', 'the byte count leaves no room for a checksum', false, 2, 4],
        ['S10100', 'the byte count is smaller than the address this record type carries', false, 2, 4],
        ['S303000000', 'the byte count is smaller than the address this record type carries', false, 2, 4],
        // A line that stops right behind its byte count has no address character to mark.
        ['S113', 'the line ends inside the address of the record', false, 2, 4],
        ['S11300', 'the line ends inside the address of the record', false, 4, 6],
        // A four byte address cut after three of its characters: the marker has to reach
        // every address character the line carries, not stop one byte short of them.
        ['S305000', 'the line ends inside the address of the record', false, 4, 7],
        // A record that is otherwise sound but spelled with a lowercase start code. GNU
        // binutils 2.30 and 2.36.1 both refuse the whole file over it ("Unexpected character
        // `s' in S-record file"), so it is an error, over the character itself.
        ['s' + REC.slice(1), 'the start code is a lowercase s, which no reader accepts', false, 0, 1],
        ['S11300000102030405060708090A0B0C0D0E0F1061', 'checksum does not match the record', false, 40, 42],
        ['S9030000FD', 'checksum does not match the record', false, 8, 10],
        ['S11300000102030405060708090A0B0C0D0E0F10', 'record declares 19 bytes after its count, the line ends after 18', false, 38, 40],
        ['S1030000', 'record declares 3 bytes after its count, the line ends after 2', false, 6, 8],
        ['S11300000102030405060708090A0B0C0D0E0F1', 'the record ends in the middle of a byte', false, 38, 39],
        [REC + '00', 'characters after the record are not part of it', true, 42, 44],
        [REC + 'ZZ', 'characters after the record are not part of it', true, 42, 44],
        [REC + ' ', 'whitespace after the record', true, 42, 43]
    ];

    const issueOf = (line: string): SRecordIssue => {
        const issue = new SRecordLine(line).issue();
        assert.notStrictEqual(issue, undefined, `a report is expected for ${JSON.stringify(line)}`);
        return issue!;
    };

    it('says what is wrong with each shape, over the characters where it is wrong', () => {
        for (const [line, message, warning, start, end] of REPORTS) {
            assert.deepStrictEqual(issueOf(line), { message, warning, start, end },
                `report for ${JSON.stringify(line)}`);
        }
    });

    it('reports for a line exactly when something is wrong with it', () => {
        // The one rule that keeps the report and the verdict from drifting apart: a line
        // is reported because it is invalid or broken, and never for another reason.
        const shapes = [''];
        for (const rcType of ALL_TYPES) {
            shapes.push(build(rcType, 0x1000, [1, 2, 3, 4]));
            shapes.push(build(rcType, 0x1000, []));
        }
        for (const [line] of REPORTS) {
            shapes.push(line);
        }
        shapes.push('   ', 'S', 'S1', 'S11', 'ZZ', ' ', '\t');

        for (const line of shapes) {
            const rec = new SRecordLine(line);
            const reported = rec.issue() !== undefined;
            assert.strictEqual(reported, rec.isInvalid() || rec.isBroken(),
                `the report and the verdict disagree for ${JSON.stringify(line)}`);
        }
    });

    it('points at characters that really are the trouble it names', () => {
        // Not a copy of the expected strings: each claim is checked against the line.
        for (const [line, message, , start, end] of REPORTS) {
            const field = line.substring(start, end);
            if (message.endsWith('is not hexadecimal')) {
                assert.strictEqual(start % 2, 0, `${message}: a byte is underlined from its first character`);
                assert.strictEqual(end - start, 2, `${message}: exactly one byte is underlined`);
                assert.ok(!/^[0-9A-Fa-f]{2}$/.test(field),
                    `${message}: ${JSON.stringify(field)} is hexadecimal after all`);
                // Which field the marker sits in is part of the claim, not only that a byte
                // is bad: two bytes of one line may be unreadable, and the report is about
                // the first one in reading order.
                const addrEnd = 4 + 2 * ADDR_BYTES[parseInt(line.charAt(1), 10)]!;
                const lastByte = Math.min(4 + 2 * parseInt(line.substr(2, 2), 16), line.length);
                if (message === 'byte count is not hexadecimal') {
                    assert.strictEqual(start, 2, `${message}: the byte count is the marked byte`);
                }
                if (message === 'address is not hexadecimal') {
                    assert.ok(start >= 4 && end <= addrEnd,
                        `${message}: ${start}..${end} lies outside the address that ends at ${addrEnd}`);
                }
                if (message === 'data is not hexadecimal') {
                    assert.ok(start >= addrEnd && end <= lastByte - 2,
                        `${message}: ${start}..${end} is the address or the checksum, not the data`);
                }
                if (message === 'checksum is not hexadecimal') {
                    assert.strictEqual(end, lastByte, `${message}: the byte the record ends with is marked`);
                }
                for (let i = 2; i < start; i += 2) {
                    assert.ok(/^[0-9A-Fa-f]{2}$/.test(line.substr(i, 2)),
                        `${message}: the byte at ${i} comes first and is not hexadecimal either`);
                }
            }
            if (message === 'checksum does not match the record') {
                // Summed here from the record, without asking the parser anything.
                let sum = 0;
                for (let i = 2; i < end - 2; i += 2) {
                    sum += parseInt(line.substr(i, 2), 16);
                }
                const wanted = ((255 - (sum & 0xFF)) & 0xFF).toString(16).toUpperCase();
                assert.notStrictEqual(field.toUpperCase(), wanted,
                    `${message}: ${field} is the checksum the record wants`);
                assert.ok(/^[0-9A-Fa-f]{2}$/.test(field), 'the checksum itself is readable');
                // Where, as well as which: the two characters of the checksum the declared
                // record ends with, not the last two characters that happen to be there.
                const declared = 4 + 2 * parseInt(line.substr(2, 2), 16);
                assert.strictEqual(end, declared, `${message}: the marker ends where the record does`);
                assert.strictEqual(start, declared - 2, `${message}: and covers its checksum only`);
            }
            if (message.endsWith('are not part of it') || message === 'whitespace after the record') {
                const declared = 4 + 2 * parseInt(line.substr(2, 2), 16);
                assert.strictEqual(start, declared,
                    `${message}: the marker starts where the declared record ends`);
                assert.strictEqual(end, line.length, `${message}: it runs to the end of the line`);
            }
            if (message.startsWith('record declares ')) {
                // Both numbers in the words are recomputed from the line here, and the
                // marker is checked to sit where the record stops: bytes that were never
                // written have no characters of their own, so the last byte present is the
                // nearest thing on screen to the trouble being described.
                const count = parseInt(line.substr(2, 2), 16);
                const declared = 4 + 2 * count;
                assert.strictEqual(message, `record declares ${count} bytes after its count, ` +
                    `the line ends after ${(line.length - 4) / 2}`, `${message}: the numbers it says`);
                assert.ok(declared > line.length, `${message}: the record is not truncated`);
                assert.ok((declared - line.length) % 2 === 0,
                    `${message}: a whole byte is missing, not half of one`);
                assert.strictEqual(end, line.length, `${message}: the marker ends where the line does`);
                assert.strictEqual(start, Math.max(2, line.length - 2),
                    `${message}: it covers the last byte present and nothing earlier`);
            }
            if (message.startsWith('the byte count ')) {
                // A count too small for its own record type is a fact about the count, so
                // the marker may not reach past it into the address next door.
                const count = parseInt(field, 16);
                const addrBytes = ADDR_BYTES[parseInt(line.charAt(1), 10)]!;
                assert.ok(/^[0-9A-Fa-f]{2}$/.test(field), `${message}: the count is readable hex`);
                assert.strictEqual(start, 2, `${message}: the marker covers the byte count`);
                assert.strictEqual(end, 4, `${message}: and nothing beyond it`);
                if (message === 'the byte count leaves no room for a checksum') {
                    assert.strictEqual(count, addrBytes,
                        `${message}: a count of ${count} beside a ${addrBytes} byte address is neither`);
                } else {
                    assert.ok(count < addrBytes,
                        `${message}: a count of ${count} is not below the ${addrBytes} byte address`);
                }
            }
            if (message === 'no record on this line') {
                assert.strictEqual(line.length, 0, `${message}: the line is not empty`);
                assert.strictEqual(start, end, `${message}: an empty line has nothing to underline`);
            }
            if (message === 'only whitespace on this line') {
                assert.ok(/^\s+$/.test(line), `${message}: ${JSON.stringify(line)} is not whitespace`);
                assert.strictEqual(start, 0, `${message}: the whitespace is the whole line`);
                assert.strictEqual(end, line.length, `${message}: and nothing more than the line`);
            }
            if (message === 'a record cannot start with whitespace') {
                assert.ok(/^\s+$/.test(field), `${message}: ${JSON.stringify(field)} is not whitespace`);
                assert.ok(!/^\s/.test(line.charAt(end)), `${message}: it stops behind the last space`);
            }
            if (message === 'does not start with S') {
                assert.ok(line.charAt(0) !== 'S' && line.charAt(0) !== 's',
                    `${message}: ${JSON.stringify(line)} does start with S`);
                assert.strictEqual(start, 0, `${message}: the first character is marked`);
                assert.strictEqual(end, 1, `${message}: and only the first character`);
            }
            if (message === 'no byte count on this line') {
                assert.ok(line.length < 4, `${message}: a count of two characters fits in ${line.length}`);
                assert.strictEqual(end, line.length, `${message}: the marker ends where the line does`);
                assert.strictEqual(start, line.length > 2 ? 2 : 0,
                    `${message}: it starts at the first character the count has, or at the line`);
            }
            if (message.endsWith('" is not supported') || message.startsWith('unknown record type ')) {
                const quoted = message.match(/"([^"]*)"/)![1] ?? '';
                assert.strictEqual(quoted, line.substr(0, 2), `${message}: it names another type`);
                assert.strictEqual(start, 0, `${message}: the record type is marked`);
                assert.strictEqual(end, 2, `${message}: its two characters, no more`);
                const digit = /[0-9]/.test(line.charAt(1));
                assert.strictEqual(message.endsWith('" is not supported'), digit,
                    `${message}: ${JSON.stringify(quoted)} is ${digit ? 'a type somebody defined'
                        : 'no record type character at all'}`);
            }
            if (message === 'the line ends inside the address of the record') {
                const addrBytes = ADDR_BYTES[parseInt(line.charAt(1), 10)]!;
                assert.ok(line.length >= 4, `${message}: the line has no byte count to trust`);
                assert.ok(line.length < 4 + 2 * addrBytes,
                    `${message}: ${line.length} characters hold the whole ${addrBytes} byte address`);
                // Only whole bytes could have been read: a line cut in the middle of a
                // byte reports the cut, whatever the half character is.
                const whole = 4 + 2 * Math.floor((line.length - 4) / 2);
                assert.ok(/^[0-9A-Fa-f]*$/.test(line.substring(4, whole)),
                    `${message}: a byte that cannot be read is what the line is short of`);
                assert.strictEqual(end, line.length, `${message}: the marker ends where the line does`);
                assert.strictEqual(start, line.length > 4 ? 4 : 2,
                    `${message}: it covers the address characters the line carries, or the byte` +
                    ` count behind them when it carries none`);
            }
            if (message === 'the record ends in the middle of a byte') {
                const count = parseInt(line.substr(2, 2), 16);
                assert.strictEqual(end - start, 1, `${message}: one character is marked, the half byte`);
                // Every byte before the cut had to be readable: the line stops halfway
                // through a byte, and what that half character is does not matter.
                for (let i = 2; i + 2 <= start; i += 2) {
                    assert.ok(/^[0-9A-Fa-f]{2}$/.test(line.substr(i, 2)),
                        `${message}: the byte at ${i} comes first and is not hexadecimal either`);
                }
                assert.strictEqual((4 + 2 * count - line.length) % 2, 1,
                    `${message}: the line is short by a whole byte, not by half of one`);
                assert.strictEqual(end, line.length, `${message}: the character left over is marked`);
            }
            assert.ok(start <= end && end <= line.length,
                `${message}: the range ${start}..${end} is not inside the line`);
        }
    });

    it('a line that is no record is reported, and repair keeps its hands off it', () => {
        for (const [line, message, warning] of REPORTS) {
            if (warning) {
                continue;
            }
            const rec = new SRecordLine(line);
            if (!rec.isInvalid()) {
                continue;
            }
            assert.strictEqual(new SRecordLine(line).repair(), false,
                `${message}: a line that is no record must never be rewritten`);
        }
    });

    it('a warning is only ever about characters that trail a whole record', () => {
        // The reason a warning is milder: nothing inside the record changes. Checked by
        // repairing and comparing, not by asserting it in words.
        for (const [line, message, warning] of REPORTS) {
            if (!warning) {
                continue;
            }
            const rec = new SRecordLine(line);
            const issue = rec.issue()!;
            const record = line.substring(0, issue.start);
            assert.strictEqual(rec.isInvalid(), false, `${message}: the record itself is sound`);
            assert.strictEqual(rec.isBroken(), true, `${message}: the line still has to be reported`);
            assert.ok(rec.repair(), `${message}: repair can take the trailing characters`);
            assert.strictEqual(rec.toString(), record,
                `${message}: not one byte of the record may change`);
        }
    });

    it('reports one thing per line, the most serious one', () => {
        // A record can hold two troubles at once. The checksum is the one that makes the
        // file wrong, so it is what is said; the trailing characters have to wait.
        const both = 'S11300000102030405060708090A0B0C0D0E0F1061ZZ';
        const issue = issueOf(both);
        assert.strictEqual(issue.message, 'checksum does not match the record');
        assert.strictEqual(issue.warning, false, 'an error is not downgraded because junk follows');

        // And a line whose header cannot be read is never described by what follows it.
        const unreadable = 'S11300000102030405060708090A0B0C0D0E0F10ZZ   ';
        assert.strictEqual(issueOf(unreadable).message, 'checksum is not hexadecimal');
    });
});
