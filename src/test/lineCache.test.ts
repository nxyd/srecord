import * as assert from 'assert';
import { SRecordLineCache, LineChange } from '../lineCache';
import { SRecordLine } from '../srecLine';

// Address field length table, kept separately on the test side so that the fixtures
// are built from the specification and not from the code under test.
const ADDR_BYTES: { [rcType: number]: number } = {
    0x00: 2, 0x01: 2, 0x02: 3, 0x03: 4,
    0x05: 2, 0x06: 3,
    0x07: 4, 0x08: 3, 0x09: 2
};

function hex(byte: number): string {
    return ('00' + ((byte & 0xFF).toString(16))).substr(-2).toUpperCase();
}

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

function bytes(count: number, first: number): number[] {
    const res: number[] = [];
    for (let i = 0; i < count; i++) { res.push((first + i) & 0xFF); }
    return res;
}

const DATA = build(0x01, 0x0000, [0x01, 0x02, 0x03, 0x04]);
const DATA2 = build(0x01, 0x0004, [0x05, 0x06, 0x07, 0x08]);
const START16 = build(0x09, 0x1234, []);
const START32 = build(0x07, 0x89abcdef, []);
const INVALID = 'JUNKLINE';

// Lines that reach the corners the cache stores as plain numbers: an address above
// 2^31, a byte range that runs past the end of the address field, a record shorter than
// it promises, a wrong checksum, lowercase input, trailing junk, an address field
// length of three, and lines that are no records at all.
const CORPUS: string[] = [
    build(0x03, 0xfffffff0, bytes(16, 0xA0)),      // address above 2^31
    build(0x01, 0xfffffff8, bytes(8, 0x00)),       // data runs to 0xFFFFFFFF
    build(0x02, 0x123456, bytes(12, 0x10)),        // 3 byte address
    build(0x07, 0xffffffff, []),                   // start address above 2^31
    build(0x03, 0x7fffffff, bytes(20, 0x01)),
    build(0x01, 0x8000, bytes(16, 0x02)),
    START16, START32,
    build(0x00, 0x0000, [0x41, 0x42]),             // header
    build(0x05, 0x0002, []),                       // record count
    DATA, DATA2,
    DATA.toLowerCase(),                            // reading is case tolerant
    'S10D00002547CD2800010203040587',              // broken: wrong checksum
    DATA.substr(0, DATA.length - 6),               // broken: truncated
    DATA + '  ',                                   // broken: trailing junk
    INVALID, 'S1', 'S', 'S10D', 'HELLO WORLD', '',
    '   ',                                         // whitespace only: no record, no exemption
    build(0x01, 0x0000, bytes(249, 0x00)),         // the widest S1 record there is
    build(0x03, 0x00000000, bytes(252, 0x00))      // the widest S3 record there is
];

/** The result a full parse of the given lines produces, for differential comparison. */
function snapshot(texts: string[]) {
    return state(new SRecordLineCache(texts));
}

/**
 * Read the whole state of a cache in the same shape as snapshot(): the line texts and,
 * for every line, the answers the cache keeps instead of a parsed record.
 */
function state(cache: SRecordLineCache) {
    const lines: string[] = [];
    for (let i = 0; i < cache.length; i++) {
        const marks = (cache.isInvalidAt(i) ? 'I' : '-') +
            (cache.isBrokenAt(i) ? 'B' : '-') +
            (cache.isDataAt(i) ? 'D' : '-') +
            (cache.isStartAddressAt(i) ? 'S' : '-');
        lines.push(`${cache.textAt(i)}|${marks}|${cache.sizeAt(i)}`);
    }
    return {
        length: cache.length,
        lines,
        size: cache.size,
        numInvalid: cache.numInvalid,
        numBroken: cache.numBroken,
        startAddress: cache.startAddress
    };
}

/**
 * Compares every per line answer of the cache with the same line parsed on the spot by
 * the parser itself. The differential against a rebuild cannot catch this: both sides
 * would be the cache. This is what stops the cache from answering differently than
 * SRecordLine does.
 */
function assertMatchesFreshParse(cache: SRecordLineCache, label: string) {
    const charProbes = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18,
        20, 24, 28, 32, 40, 52];

    for (let i = 0; i < cache.length; i++) {
        const text = cache.textAt(i)!;
        const expected = new SRecordLine(text);
        const where = `${label}, line ${i}: "${text}"`;

        // The one answer the cache is allowed to differ on: a line holding nothing is no
        // record, yet the document does not report its last line when that line is empty,
        // because that is the line a trailing line break leaves behind. Every other line
        // has to answer exactly what a fresh parse answers.
        const exemptLastEmpty = i === cache.length - 1 && text.length === 0;
        assert.strictEqual(cache.isInvalidAt(i), exemptLastEmpty ? false : expected.isInvalid(),
            `${where} (isInvalid)`);
        assert.strictEqual(cache.isBrokenAt(i), expected.isBroken(), `${where} (isBroken)`);
        assert.strictEqual(cache.isDataAt(i), expected.isData(), `${where} (isData)`);
        assert.strictEqual(cache.isStartAddressAt(i), expected.isStartAddress(),
            `${where} (isStartAddress)`);
        assert.strictEqual(cache.sizeAt(i), expected.size(), `${where} (size)`);

        const addressProbes = [-2, -1, 0, 1, 2, 3, 7, 8, 9, 15, 16, 17, 248, 249, 250, 252,
            253, 254, 255, 256, 257];
        if (Number.isFinite(expected.address)) {
            for (const delta of addressProbes) {
                const address = expected.address + delta;
                if (address < 0) {
                    continue;
                }
                assert.strictEqual(cache.addressToCharAt(i, address),
                    expected.addressToChar(address),
                    `${where} (addressToChar of 0x${address.toString(16)})`);
            }
        }

        for (const probe of charProbes.concat([text.length - 1, text.length, text.length + 1])) {
            if (probe < 0) {
                continue;
            }
            assert.strictEqual(cache.charToAddressAt(i, probe), expected.charToAddress(probe),
                `${where} (charToAddress of ${probe})`);
        }
    }

    // The aggregate the status bar prints, checked the same way: the last start record
    // of the file wins, and it is read back as an unsigned number.
    let startAddress = -1;
    for (let i = 0; i < cache.length; i++) {
        if (new SRecordLine(cache.textAt(i)!).isStartAddress()) {
            startAddress = new SRecordLine(cache.textAt(i)!).startAddress();
        }
    }
    assert.strictEqual(cache.startAddress, startAddress, `${label} (start address)`);
}

/** Replace a region with a text, exactly the way a text model does it. */
function applyToTexts(texts: string[], change: LineChange): string[] {
    const prefix = texts[change.startLine].slice(0, change.startChar);
    const suffix = texts[change.endLine].slice(change.endChar);
    const pieces = (prefix + change.text + suffix).split('\n');
    return texts.slice(0, change.startLine).concat(pieces, texts.slice(change.endLine + 1));
}

/**
 * Counts how many lines are really parsed while the action runs. size() is called once
 * per parsed line by the cache, so this counts parses without pinning how a line is
 * stored.
 */
function countParsed(action: () => void): number {
    const prototype = SRecordLine.prototype;
    const original = prototype.size;
    let calls = 0;
    prototype.size = function (this: SRecordLine): number {
        calls++;
        return original.call(this);
    };
    try {
        action();
    } finally {
        prototype.size = original;
    }
    return calls;
}

describe('SRecordLineCache: full rebuild', () => {
    it('reports the size, the invalid count and the start address of a file', () => {
        const cache = new SRecordLineCache([DATA, DATA2, INVALID, START16]);
        assert.strictEqual(cache.length, 4);
        assert.strictEqual(cache.size, 8, 'four data bytes per data record');
        assert.strictEqual(cache.numInvalid, 1);
        assert.strictEqual(cache.startAddress, 0x1234);
    });

    it('takes the start address of the last start record when there are several', () => {
        const cache = new SRecordLineCache([START16, DATA, START32]);
        assert.strictEqual(cache.startAddress, 0x89abcdef);
    });

    it('reads a four byte start address back without a sign', () => {
        const cache = new SRecordLineCache([DATA, build(0x07, 0xffffffff, [])]);
        assert.strictEqual(cache.startAddress, 0xffffffff);
    });

    it('maps the bytes of a record whose address sits above 2^31', () => {
        const wide = build(0x03, 0xfffffff0, bytes(16, 0xA0));
        const cache = new SRecordLineCache([wide]);
        assert.strictEqual(cache.addressToCharAt(0, 0xfffffff0), 12, 'first byte of the data');
        assert.strictEqual(cache.addressToCharAt(0, 0xffffffff), 42, 'last byte of the data');
        assert.strictEqual(cache.charToAddressAt(0, 42), 0xffffffff);
        assert.strictEqual(cache.charToAddressAt(0, 44), -1, 'the checksum holds no byte');
        assert.strictEqual(cache.addressToCharAt(0, 0xfffffff1), 14);
    });

    it('reports no start address at all for a file without one', () => {
        const cache = new SRecordLineCache([DATA, INVALID]);
        assert.strictEqual(cache.startAddress, -1);
    });

    it('is empty when there are no lines', () => {
        const cache = new SRecordLineCache([]);
        assert.strictEqual(cache.length, 0);
        assert.strictEqual(cache.size, 0);
        assert.strictEqual(cache.numInvalid, 0);
        assert.strictEqual(cache.startAddress, -1);
        assert.strictEqual(cache.parseLineAt(0), undefined);
        assert.strictEqual(cache.textAt(0), undefined);
        assert.strictEqual(cache.sizeAt(0), 0);
        assert.strictEqual(cache.isInvalidAt(0), false);
        assert.strictEqual(cache.isBrokenAt(0), false);
        assert.strictEqual(cache.isDataAt(0), false);
        assert.strictEqual(cache.addressToCharAt(0, 0), -1);
        assert.strictEqual(cache.charToAddressAt(0, 0), -1);
    });

    it('answers for every line of a corpus what a fresh parse answers', () => {
        assertMatchesFreshParse(new SRecordLineCache(CORPUS), 'corpus');
    });
});

describe('SRecordLineCache: an empty line is exempt only as the last line', () => {
    const file = [DATA, '', DATA2, ''];

    it('reports an empty line inside the file and spares only the one at the end', () => {
        const cache = new SRecordLineCache(file);
        assert.strictEqual(cache.isInvalidAt(0), false, 'a legal record is not reported');
        assert.strictEqual(cache.isInvalidAt(1), true, 'a blank line between records is reported');
        assert.strictEqual(cache.isInvalidAt(2), false, 'a legal record is not reported');
        assert.strictEqual(cache.isInvalidAt(3), false,
            'the empty line a trailing line break leaves is not reported');
        assert.strictEqual(cache.numInvalid, 1, 'and the total has to say one');
    });

    it('counts exactly the lines it reports', () => {
        // The aggregate and the per line answer are the same rule or the status bar and
        // the squiggles drift apart, so both are checked against each other.
        const shapes = [file, ['', DATA, ''], ['', ''], [''], [DATA, ''],
            [INVALID, '', ''], [DATA], ['', '']];
        for (const texts of shapes) {
            const cache = new SRecordLineCache(texts);
            let marked = 0;
            for (let i = 0; i < cache.length; i++) {
                if (cache.isInvalidAt(i)) {
                    marked++;
                }
            }
            assert.strictEqual(cache.numInvalid, marked,
                `the total and the markers disagree for ${JSON.stringify(texts)}`);
        }
    });

    it('loses the exemption when a line appears below the empty one', () => {
        const cache = new SRecordLineCache(file);
        assert.strictEqual(cache.isInvalidAt(3), false, 'exempt while it is the last line');

        const applied = cache.applyChange({
            startLine: 3, startChar: 0, endLine: 3, endChar: 0, text: '\n' + DATA
        });
        assert.ok(applied, 'the change must be accepted');

        assert.strictEqual(cache.length, 5);
        assert.strictEqual(cache.isInvalidAt(3), true, 'the same line sits inside the file now');
        assert.strictEqual(cache.numInvalid, 2, 'both blank lines are reported');
        // The whole point of deriving the exemption on read: nothing below had to be
        // parsed again for the line above to change its answer.
        assert.deepStrictEqual(state(cache), snapshot([DATA, '', DATA2, '', DATA]));
    });

    it('gives the exemption back when the line below it is deleted again', () => {
        const cache = new SRecordLineCache([DATA, '', DATA2, '', DATA]);
        assert.strictEqual(cache.isInvalidAt(3), true, 'inside the file, so reported');

        // From the start of the empty line to the end of the line below it: that removes
        // the line break as well, which is what makes the empty line the last one again.
        const applied = cache.applyChange({
            startLine: 3, startChar: 0, endLine: 4, endChar: DATA.length, text: ''
        });
        assert.ok(applied, 'the change must be accepted');

        assert.strictEqual(cache.isInvalidAt(3), false, 'it is the last line again');
        assert.strictEqual(cache.numInvalid, 1);
        assert.deepStrictEqual(state(cache), snapshot([DATA, '', DATA2, '']));
    });

    it('keeps a file whose whole content is one line break clean', () => {
        // The shape that must never show an error: an empty editor, or a file holding a
        // single line break.
        const cache = new SRecordLineCache(['']);
        assert.strictEqual(cache.isInvalidAt(0), false);
        assert.strictEqual(cache.numInvalid, 0);
    });

    it('keeps reporting a blank line that only looks like the last one', () => {
        // Two line breaks at the end: one empty line is the document's last, the other
        // one is inside the file, and the format stops reading there.
        const cache = new SRecordLineCache([DATA, '', '']);
        assert.strictEqual(cache.isInvalidAt(1), true, 'the first blank line is inside the file');
        assert.strictEqual(cache.isInvalidAt(2), false, 'the last one is exempt');
        assert.strictEqual(cache.numInvalid, 1);
    });
});

describe('SRecordLineCache: incremental change equals a full rebuild', () => {
    const base = [DATA, DATA2, INVALID, START16];

    const cases: { title: string, change: LineChange }[] = [
        { title: 'a character added in the middle of a line', change: { startLine: 0, startChar: 5, endLine: 0, endChar: 5, text: 'A' } },
        { title: 'a character deleted from a line', change: { startLine: 0, startChar: 5, endLine: 0, endChar: 6, text: '' } },
        { title: 'a whole line replaced', change: { startLine: 1, startChar: 0, endLine: 1, endChar: DATA2.length, text: INVALID } },
        { title: 'a line made valid again', change: { startLine: 2, startChar: 0, endLine: 2, endChar: INVALID.length, text: DATA } },
        { title: 'a new line inserted in the middle', change: { startLine: 1, startChar: 0, endLine: 1, endChar: 0, text: INVALID + '\n' } },
        { title: 'a line removed', change: { startLine: 1, startChar: 0, endLine: 1, endChar: DATA2.length, text: '' } },
        { title: 'two lines joined', change: { startLine: 0, startChar: DATA.length, endLine: 1, endChar: 0, text: '' } },
        { title: 'several lines replaced at once', change: { startLine: 0, startChar: 2, endLine: 2, endChar: 3, text: 'FF\n' + DATA + '\n' } },
        { title: 'a change at the very end of the file', change: { startLine: 3, startChar: START16.length, endLine: 3, endChar: START16.length, text: '\n' + START32 } },
        { title: 'an empty line inserted', change: { startLine: 0, startChar: 0, endLine: 0, endChar: 0, text: '\n' } }
    ];

    for (const testCase of cases) {
        it(`produces the same content and the same totals as a rebuild: ${testCase.title}`, () => {
            const cache = new SRecordLineCache(base);
            const applied = cache.applyChange(testCase.change);
            assert.ok(applied, 'the change must be accepted');
            assert.deepStrictEqual(state(cache), snapshot(applyToTexts(base, testCase.change)));
        });
    }

    it('keeps every per line answer right through a change of its own line', () => {
        const cache = new SRecordLineCache(CORPUS);
        const change: LineChange = { startLine: 0, startChar: 0, endLine: 0, endChar: 0, text: DATA + '\n' };
        assert.ok(cache.applyChange(change));
        assertMatchesFreshParse(cache, 'corpus with one line inserted on top');
    });

    it('keeps every per line answer right through a change in the middle', () => {
        const cache = new SRecordLineCache(CORPUS);
        const change: LineChange = {
            startLine: 10, startChar: 2, endLine: 12, endChar: 4,
            text: build(0x02, 0xabcdef, bytes(9, 0x30)) + '\n'
        };
        assert.ok(cache.applyChange(change));
        assertMatchesFreshParse(cache, 'corpus with three lines replaced');
    });

    it('keeps every per line answer right through a change at the end', () => {
        const cache = new SRecordLineCache(CORPUS);
        const last = CORPUS.length - 1;
        const change: LineChange = {
            startLine: last, startChar: CORPUS[last].length, endLine: last, endChar: CORPUS[last].length,
            text: '\n' + build(0x01, 0xfffffff8, bytes(8, 0x00))
        };
        assert.ok(cache.applyChange(change));
        assertMatchesFreshParse(cache, 'corpus with one line appended');
    });
});

describe('SRecordLineCache: only the produced lines are re-parsed', () => {
    it('parses one line for a keystroke in a large file', () => {
        const texts: string[] = [];
        for (let i = 0; i < 20000; i++) { texts.push(DATA); }
        const cache = new SRecordLineCache(texts);

        const parses = countParsed(() => {
            assert.ok(cache.applyChange({ startLine: 10000, startChar: 4, endLine: 10000, endChar: 4, text: 'F' }));
        });

        assert.strictEqual(parses, 1, 'one edited line, one parse');
        assert.strictEqual(cache.length, 20000);
    });

    it('parses two lines when a keystroke splits a line in two', () => {
        const texts: string[] = [];
        for (let i = 0; i < 20000; i++) { texts.push(DATA); }
        const cache = new SRecordLineCache(texts);

        const parses = countParsed(() => {
            assert.ok(cache.applyChange({ startLine: 10000, startChar: 10, endLine: 10000, endChar: 10, text: '\n' }));
        });

        assert.strictEqual(parses, 2, 'the line and the empty one it left behind');
        assert.strictEqual(cache.length, 20001);
    });

    it('parses two lines when a line break is deleted in a large file', () => {
        const texts: string[] = [];
        for (let i = 0; i < 5000; i++) { texts.push(DATA); }
        const cache = new SRecordLineCache(texts);

        const parses = countParsed(() => {
            assert.ok(cache.applyChange({ startLine: 2500, startChar: 0, endLine: 2501, endChar: 0, text: '' }));
        });

        assert.strictEqual(parses, 1, 'the two lines became one');
        assert.strictEqual(cache.length, 4999);
    });

    it('parses the pasted lines only when thousands are inserted', () => {
        const base: string[] = [];
        for (let i = 0; i < 4000; i++) { base.push(DATA); }
        const cache = new SRecordLineCache(base);
        const pasted: string[] = [];
        for (let i = 0; i < 5000; i++) { pasted.push(i % 4 === 0 ? INVALID : DATA2); }

        const change: LineChange = { startLine: 2000, startChar: 0, endLine: 2000, endChar: 0, text: pasted.join('\n') + '\n' };

        const parses = countParsed(() => { assert.ok(cache.applyChange(change)); });

        assert.strictEqual(parses, 5001, 'the pasted lines plus the one that was split');
        assert.strictEqual(cache.length, 9000, 'the 5000 pasted lines plus the one that was split');
        assert.deepStrictEqual(state(cache), snapshot(applyToTexts(base, change)));
    });

    it('parses nothing when a range of thousands of lines is only deleted', () => {
        const texts: string[] = [];
        for (let i = 0; i < 3000; i++) { texts.push(i % 3 === 0 ? INVALID : DATA); }
        const cache = new SRecordLineCache(texts);

        const parses = countParsed(() => {
            assert.ok(cache.applyChange({ startLine: 100, startChar: 0, endLine: 2900, endChar: 0, text: '' }));
        });

        assert.strictEqual(parses, 1, 'the two ends joined into a single line');
    });

    it('parses everything exactly once when the cache is built', () => {
        const texts = CORPUS.concat(CORPUS, CORPUS);
        const parses = countParsed(() => { new SRecordLineCache(texts); });
        assert.strictEqual(parses, texts.length);
    });

    it('holds on to no record: asking twice parses twice', () => {
        const cache = new SRecordLineCache([DATA, DATA2]);
        const first = cache.parseLineAt(0);
        const second = cache.parseLineAt(0);

        assert.ok(first && second);
        assert.strictEqual(first.toString(), second.toString(),
            'the same text is parsed, so the answer is the same');
        assert.notStrictEqual(first, second,
            'nothing is kept: a record is built on request and dropped afterwards');
    });
});

describe('SRecordLineCache: the start address follows the records', () => {
    it('is recomputed when the record it came from is deleted', () => {
        const cache = new SRecordLineCache([START16, DATA, START32, DATA2]);
        assert.strictEqual(cache.startAddress, 0x89abcdef);
        assert.ok(cache.applyChange({ startLine: 2, startChar: 0, endLine: 2, endChar: START32.length, text: '' }));
        assert.strictEqual(cache.startAddress, 0x1234, 'the earlier start record takes over');
    });

    it('is recomputed when the record it came from is rewritten', () => {
        const cache = new SRecordLineCache([DATA, START16]);
        assert.ok(cache.applyChange({ startLine: 1, startChar: 0, endLine: 1, endChar: START16.length, text: INVALID }));
        assert.strictEqual(cache.startAddress, -1);
    });

    it('adopts a start record added at the end', () => {
        const cache = new SRecordLineCache([DATA, START16]);
        assert.ok(cache.applyChange({ startLine: 1, startChar: START16.length, endLine: 1, endChar: START16.length, text: '\n' + START32 }));
        assert.strictEqual(cache.startAddress, 0x89abcdef);
    });

    it('adopts a start record inserted in front of the one it holds', () => {
        const cache = new SRecordLineCache([START16, DATA]);
        assert.ok(cache.applyChange({ startLine: 0, startChar: 0, endLine: 0, endChar: 0, text: START32 + '\n' }));
        assert.strictEqual(cache.startAddress, 0x1234, 'the record behind still wins');
    });

    it('keeps its value across a change that moved the record it came from', () => {
        const cache = new SRecordLineCache([DATA, DATA, DATA, START16]);
        assert.ok(cache.applyChange({ startLine: 0, startChar: 0, endLine: 0, endChar: 0, text: INVALID + '\n' }));
        assert.strictEqual(cache.startAddress, 0x1234);
        assert.ok(cache.applyChange({ startLine: 0, startChar: 0, endLine: 1, endChar: 0, text: '' }));
        assert.strictEqual(cache.startAddress, 0x1234);
    });

    it('survives an edit far away from it', () => {
        const cache = new SRecordLineCache([INVALID, INVALID, DATA, START16]);
        assert.ok(cache.applyChange({ startLine: 0, startChar: 0, endLine: 0, endChar: 0, text: DATA + '\n' }));
        assert.strictEqual(cache.startAddress, 0x1234);
        assert.strictEqual(cache.length, 5);
    });
});

describe('SRecordLineCache: refuses what it cannot trust', () => {
    const cacheFixture = () => new SRecordLineCache([DATA, DATA2]);

    it('refuses a start line outside the file', () => {
        assert.strictEqual(cacheFixture().applyChange({ startLine: 9, startChar: 0, endLine: 9, endChar: 0, text: 'x' }), undefined);
    });

    it('refuses a negative line', () => {
        assert.strictEqual(cacheFixture().applyChange({ startLine: -1, startChar: 0, endLine: 0, endChar: 0, text: 'x' }), undefined);
    });

    it('refuses an end line before the start line', () => {
        assert.strictEqual(cacheFixture().applyChange({ startLine: 1, startChar: 0, endLine: 0, endChar: 0, text: 'x' }), undefined);
    });

    it('refuses a character past the end of its line', () => {
        assert.strictEqual(cacheFixture().applyChange({ startLine: 0, startChar: DATA.length + 1, endLine: 0, endChar: 0, text: 'x' }), undefined);
    });

    it('refuses non integer coordinates', () => {
        assert.strictEqual(cacheFixture().applyChange({ startLine: 0.5, startChar: 0, endLine: 0, endChar: 0, text: 'x' }), undefined);
    });

    it('takes the CRLF line break a document with CRLF endings reports', () => {
        // Measured in a real instance: a CRLF document reports one inserted newline as
        // "\r\n". The cache holds lines, so that pair is one line break here.
        const crlf = new SRecordLineCache([DATA, DATA2]);
        const lf = new SRecordLineCache([DATA, DATA2]);
        const applied = crlf.applyChange({ startLine: 0, startChar: 3, endLine: 0, endChar: 3, text: '\r\n' });
        assert.deepStrictEqual(applied, { startLine: 0, count: 2, structural: true });
        assert.ok(lf.applyChange({ startLine: 0, startChar: 3, endLine: 0, endChar: 3, text: '\n' }));
        assert.deepStrictEqual(state(crlf), state(lf));
    });

    it('refuses a carriage return that is not part of a CRLF pair', () => {
        assert.strictEqual(new SRecordLineCache([DATA]).applyChange({ startLine: 0, startChar: 0, endLine: 0, endChar: 0, text: '\r' }), undefined);
        assert.strictEqual(new SRecordLineCache([DATA]).applyChange({ startLine: 0, startChar: 0, endLine: 0, endChar: 0, text: 'a\rb' }), undefined);
    });

    it('refuses any change when the file has no lines at all', () => {
        assert.strictEqual(new SRecordLineCache([]).applyChange({ startLine: 0, startChar: 0, endLine: 0, endChar: 0, text: DATA }), undefined);
    });

    it('leaves the state untouched when it refuses', () => {
        const cache = cacheFixture();
        cache.applyChange({ startLine: 99, startChar: 0, endLine: 99, endChar: 0, text: 'x' });
        assert.deepStrictEqual(state(cache), state(new SRecordLineCache([DATA, DATA2])));
    });
});

describe('SRecordLineCache: a change producing many lines', () => {
    it('inserts more lines than a spread of arguments could carry', () => {
        const base = [DATA];
        const cache = new SRecordLineCache(base);
        const pasted: string[] = [];
        for (let i = 0; i < 20000; i++) { pasted.push(DATA2); }

        const change: LineChange = { startLine: 0, startChar: 0, endLine: 0, endChar: 0, text: pasted.join('\n') + '\n' };
        const applied = cache.applyChange(change);
        assert.ok(applied, 'the change must be accepted');
        assert.strictEqual(cache.length, 20001);
        assert.deepStrictEqual(state(cache), snapshot(applyToTexts(base, change)));
    });

    it('pastes thousands of lines in the middle of a file and keeps the lines below', () => {
        const base: string[] = [];
        for (let i = 0; i < 4000; i++) { base.push(DATA); }
        const cache = new SRecordLineCache(base);
        const pasted: string[] = [];
        for (let i = 0; i < 5000; i++) { pasted.push(INVALID); }

        const change: LineChange = { startLine: 2000, startChar: 0, endLine: 2000, endChar: 0, text: pasted.join('\n') + '\n' };
        const applied = cache.applyChange(change);
        assert.ok(applied);

        assert.deepStrictEqual(state(cache), snapshot(applyToTexts(base, change)));
        assert.strictEqual(cache.numInvalid, 5000);
    });

    it('removes a range spanning thousands of lines', () => {
        const texts: string[] = [];
        for (let i = 0; i < 3000; i++) { texts.push(i % 3 === 0 ? INVALID : DATA); }
        const cache = new SRecordLineCache(texts);
        const change: LineChange = { startLine: 100, startChar: 0, endLine: 2900, endChar: 0, text: '' };
        const applied = cache.applyChange(change);
        assert.ok(applied);
        assert.deepStrictEqual(state(cache), snapshot(applyToTexts(texts, change)));
    });

    it('stays exact for paste sizes on both sides of the splice threshold', () => {
        const base: string[] = [];
        for (let i = 0; i < 900; i++) { base.push(i % 7 === 0 ? INVALID : DATA); }

        // The cache switches strategy above 512 produced lines; both sides are checked.
        for (const size of [1, 2, 511, 512, 513, 1000, 2049]) {
            for (const at of [0, 1, 450, 899]) {
                const cache = new SRecordLineCache(base);
                const pasted: string[] = [];
                for (let i = 0; i < size; i++) { pasted.push(i % 5 === 0 ? INVALID : DATA2); }
                const change: LineChange = {
                    startLine: at, startChar: 3, endLine: at, endChar: 3,
                    text: pasted.join('\n') + '\n'
                };

                const applied = cache.applyChange(change);
                assert.ok(applied, `a paste of ${size} lines at line ${at} must be accepted`);
                assert.deepStrictEqual(state(cache), snapshot(applyToTexts(base, change)),
                    `paste of ${size} lines at line ${at}`);
            }
        }
    });
});

describe('SRecordLineCache: what a line costs', () => {
    function many(n: number, line: string): string[] {
        const texts: string[] = [];
        for (let i = 0; i < n; i++) { texts.push(line); }
        return texts;
    }

    it('costs nothing for a file without lines', () => {
        assert.strictEqual(new SRecordLineCache([]).retainedRecordBytes, 0);
    });

    it('costs the same per line whether the records carry 4 bytes or 252', () => {
        const n = 5000;
        const narrow = new SRecordLineCache(many(n, DATA));
        const widest3 = new SRecordLineCache(many(n, build(0x03, 0x00000000, bytes(252, 0))));
        const widest1 = new SRecordLineCache(many(n, build(0x01, 0x0000, bytes(249, 0))));

        // A record that carries 63 times more data must not cost more to keep. This is
        // what breaks first when per line state grows with the content again.
        assert.strictEqual(widest3.retainedRecordBytes, narrow.retainedRecordBytes);
        assert.strictEqual(widest1.retainedRecordBytes, narrow.retainedRecordBytes);
    });

    it('costs eight bytes per line, where a parsed record cost 283 to 420', () => {
        const cache = new SRecordLineCache(many(20000, build(0x03, 0x00000000, bytes(252, 0))));
        // 283 B/line (S1) and 420 B/line (S3) were measured in a real VS Code instance
        // by keeping one parsed record per line; 100000 lines cost 40 MB to 60 MB that way.
        assert.ok(cache.retainedRecordBytes <= cache.length * 8,
            `${cache.retainedRecordBytes} bytes for ${cache.length} lines is ` +
            `${(cache.retainedRecordBytes / cache.length).toFixed(1)} per line`);
    });

    it('does not grow while the file is edited', () => {
        const cache = new SRecordLineCache(many(1000, DATA));
        const before = cache.retainedRecordBytes;

        for (let i = 0; i < 2000; i++) {
            const line = i % 1000;
            assert.ok(cache.applyChange({
                startLine: line, startChar: 4, endLine: line, endChar: 5,
                text: String.fromCharCode(48 + (i % 10))
            }));
        }

        assert.strictEqual(cache.retainedRecordBytes, before,
            'inline edits rewrite the slots of the lines they touch');

        for (let i = 0; i < 500; i++) {
            assert.ok(cache.applyChange({ startLine: 0, startChar: 0, endLine: 0, endChar: 0, text: INVALID + '\n' }));
            assert.ok(cache.applyChange({ startLine: 0, startChar: 0, endLine: 1, endChar: 0, text: '' }));
        }

        assert.strictEqual(cache.length, 1000);
        assert.strictEqual(cache.retainedRecordBytes, before,
            'inserting and deleting again leaves no residue behind');
    });
});

describe('SRecordLineCache: randomised edits never drift away from a rebuild', () => {
    // Deterministic generator, so a failure is reproducible from the seed alone.
    function random(seed: number): () => number {
        let s = seed >>> 0;
        return () => {
            s += 0x6D2B79F5;
            let t = s;
            t = Math.imul(t ^ (t >>> 15), t | 1);
            t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
            return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
        };
    }

    const texts = [DATA, DATA2, INVALID, START16, '', build(0x00, 0x0000, [0x41, 0x42]),
        build(0x03, 0x00100000, [1, 2, 3]), build(0x05, 0x0000, []),
        build(0x03, 0xfffffff0, bytes(16, 0xA0)), build(0x07, 0xffffffff, []),
        'S10D00002547CD2800010203040587', build(0x02, 0x123456, bytes(12, 0x10))];
    const snippets = ['', '\n', '\n' + INVALID, DATA + '\n', 'ZZ', 'FF', '\n\n', START32, '0',
        '\n' + DATA + '\n' + DATA2, '\n' + build(0x03, 0xfffffff0, bytes(16, 0xA0)) + '\n'];

    it('stays identical to a full rebuild over 2400 random edits from 12 seeds', () => {
        for (let seed = 1; seed <= 12; seed++) {
            const rnd = random(seed);
            let live = texts.slice();
            const cache = new SRecordLineCache(live);

            for (let round = 0; round < 200; round++) {
                const startLine = Math.floor(rnd() * live.length);
                const endLine = startLine + Math.floor(rnd() * (live.length - startLine));
                const change: LineChange = {
                    startLine: startLine,
                    startChar: Math.floor(rnd() * (live[startLine].length + 1)),
                    endLine: endLine,
                    endChar: Math.floor(rnd() * (live[endLine].length + 1)),
                    text: snippets[Math.floor(rnd() * snippets.length)]
                };

                const applied = cache.applyChange(change);
                assert.ok(applied, `seed ${seed} round ${round}: change rejected: ${JSON.stringify(change)}`);

                live = applyToTexts(live, change);
                assert.deepStrictEqual(state(cache), snapshot(live),
                    `seed ${seed} round ${round} diverged after ${JSON.stringify(change)}`);
            }
        }
    });

    it('answers like a fresh parse after 600 random edits from 6 seeds', () => {
        for (let seed = 101; seed <= 106; seed++) {
            const rnd = random(seed);
            let live = CORPUS.slice();
            const cache = new SRecordLineCache(live);

            for (let round = 0; round < 100; round++) {
                const startLine = Math.floor(rnd() * live.length);
                const endLine = startLine + Math.floor(rnd() * (live.length - startLine));
                const change: LineChange = {
                    startLine: startLine,
                    startChar: Math.floor(rnd() * (live[startLine].length + 1)),
                    endLine: endLine,
                    endChar: Math.floor(rnd() * (live[endLine].length + 1)),
                    text: snippets[Math.floor(rnd() * snippets.length)]
                };

                assert.ok(cache.applyChange(change),
                    `seed ${seed} round ${round}: change rejected: ${JSON.stringify(change)}`);
                live = applyToTexts(live, change);
                assertMatchesFreshParse(cache, `seed ${seed} round ${round}`);
            }
        }
    });
});
