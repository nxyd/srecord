var TYPES = {
    HEADER: 0x00,
    DATA_16: 0x01,
    DATA_24: 0x02,
    DATA_32: 0x03,
    COUNT_16: 0x05,
    COUNT_24: 0x06,
    START_ADDRESS_32: 0x07,
    START_ADDRESS_24: 0x08,
    START_ADDRESS_16: 0x09
}

    // Number of bytes the address field occupies for each record type.
    // For S5/S6 the "address" is always 0x0000 and what follows is the record count
    // field (data, not an address).
export const ADDR_BYTES: { [rcType: number]: number } = {
    0x00: 2,
    0x01: 2,
    0x02: 3,
    0x03: 4,
    0x05: 2,
    0x06: 3,
    0x07: 4,
    0x08: 3,
    0x09: 2
}

/**
 * What is wrong with a line, counted in characters of that same line.
 *
 * The parser knows why a line is not a sound record and which bytes it rested on, so it
 * says both and leaves the editor side to turn them into a marker; nothing here knows
 * about vscode. `warning` marks the one kind of defect that leaves the record itself
 * untouched - characters trailing a complete record, which no reader is asked to
 * interpret. Everything else is a record that is wrong in itself.
 */
// A hexadecimal digit by its character code, -1 for every other character. Read through
// a table instead of a substring and a regular expression: see SRecordLine.hexAt.
const HEX_VALUE: Int8Array = (() => {
    const table = new Int8Array(128).fill(-1);
    for (let digit = 0; digit <= 9; digit++) {
        table[0x30 + digit] = digit;
    }
    for (let digit = 0; digit <= 5; digit++) {
        table[0x41 + digit] = 10 + digit;
        table[0x61 + digit] = 10 + digit;
    }
    return table;
})();

export interface SRecordIssue {
    message: string;
    warning: boolean;
    start: number;
    end: number;
}

export class SRecordLine {
    startCode: string;
    rcType: number;
    byteCount: number;
    nbData: number;
    address: number;
    data: number[];
    checksum: number;

    private _addrBytes: number;
    private _correctHdr: boolean;
    private _byteSum: number;
    private _isData: boolean;
    private _isCount: boolean;
    private _isStartAddress: boolean;
    private _isEmptyLine: boolean;
    private _lengthMatches: boolean;
    // The record is spelled with a lowercase start code, which no reader accepts: the
    // format's start code is an uppercase "S" (measured, see issue()).
    private _startCodeLower: boolean;
    // Byte index of the first byte that is present but not hexadecimal, -1 while every
    // byte that was read parsed. One byte is two characters (hexByte), so this single
    // number says both which field is at fault and which characters to point at.
    private _badByteIndex: number;
    // The line exactly as it arrived: repair() rewrites the record, while a report is
    // about the text that is on screen.
    private _text: string;

    constructor(lineString: string) {
        this.startCode = '';
        this.rcType = NaN;
        this.byteCount = NaN;
        this.nbData = NaN;
        this.address = NaN;
        this.checksum = NaN;
        this.data = [];
        this._addrBytes = 0;
        this._byteSum = 0;
        this._isData = false;
        this._isCount = false;
        this._isStartAddress = false;
        this._isEmptyLine = lineString.length == 0;
        this._correctHdr = false;
        this._lengthMatches = false;
        this._startCodeLower = false;
        this._badByteIndex = -1;
        this._text = lineString;

        // At least "S" + type + byte count is needed to have a header
        if (lineString.length < 4) {
            return;
        }

        this.startCode = lineString.charAt(0);
        this._startCodeLower = this.startCode === 's';
        this.rcType = parseInt(lineString.charAt(1), 10);
        this._addrBytes = ADDR_BYTES[this.rcType];
        // A lowercase start code is read, so that the line can be repaired instead of being
        // thrown away, but it is not accepted: the format's start code is an uppercase "S",
        // and GNU binutils 2.30 and 2.36.1 both refuse the whole file with "Unexpected
        // character `s' in S-record file". The hexadecimal fields are another matter - both
        // versions read lowercase digits - so those stay case tolerant.
        if ((this.startCode !== 'S' && this.startCode !== 's') ||
            !Number.isFinite(this.rcType) ||
            this._addrBytes === undefined) {
            return;
        }

        this.byteCount = this.parseByte(lineString, 0);
        // byteCount does not include itself: address bytes + data bytes + checksum
        this.nbData = this.byteCount - this._addrBytes - 1;
        // A byte count that is not hexadecimal was read as 0 above and lands here as well,
        // so this one test covers both "the count leaves no room for a record" and "there
        // is no readable count at all".
        if (this.nbData < 0) {
            return;
        }

        let address = 0;
        for (let i = 0; i < this._addrBytes; i++) {
            address = address * 256 + this.parseByte(lineString, 1 + i);
        }
        this.address = address >>> 0;

        this._isData = this.rcType === TYPES.DATA_16 ||
            this.rcType === TYPES.DATA_24 ||
            this.rcType === TYPES.DATA_32;
        this._isCount = this.rcType === TYPES.COUNT_16 || this.rcType === TYPES.COUNT_24;
        this._isStartAddress = this.rcType === TYPES.START_ADDRESS_16 ||
            this.rcType === TYPES.START_ADDRESS_24 ||
            this.rcType === TYPES.START_ADDRESS_32;

        // Everything after count and the address is candidate data, capped at the
        // amount declared by byteCount
        const dataStart = 1 + this._addrBytes;
        const nbAvailable = Math.trunc((lineString.length - 2 - 2 * dataStart) / 2);
        const nb = Math.min(Math.max(nbAvailable, 0), this.nbData);
        for (let i = 0; i < nb; i++) {
            this.data.push(this.parseByte(lineString, dataStart + i));
        }

        // The checksum is read by position (never "end of line"), so trailing junk on
        // the line cannot masquerade as the checksum
        this.checksum = this.peekByte(lineString, dataStart + this.nbData);

        this._lengthMatches = lineString.length === (4 + 2 * this.byteCount);
        this._correctHdr = !this._malformed(lineString);
    }

    // Where a byte starts on the line, or -1 when the line stops before it does.
    private static byteAt(lineString: string, byteId: number): number {
        const at = 2 + 2 * byteId;
        return at + 1 < lineString.length ? at : -1;
    }

    // The value of the byte at that position, or -1 when it is not two hexadecimal
    // characters.
    //
    // This is the hot path of the whole extension: a wide record reads 255 bytes, and
    // reading one through a substring, a regular expression and parseInt costs about
    // eight times what two table lookups cost (measured on 25 million bytes: 869 ms
    // against 114 ms). A 100000 record S3 file parsed in 1127 ms before, which is the
    // one place where a file of that size was felt on open.
    private static hexAt(lineString: string, byteId: number): number {
        const at = SRecordLine.byteAt(lineString, byteId);
        if (at < 0) {
            return -1;
        }
        const hi = lineString.charCodeAt(at);
        const lo = lineString.charCodeAt(at + 1);
        const high = hi < 128 ? HEX_VALUE[hi] : -1;
        const low = lo < 128 ? HEX_VALUE[lo] : -1;
        return high < 0 || low < 0 ? -1 : (high << 4) | low;
    }

    // Read one byte and add it to the checksum sum. A byte that is not on the line reads
    // as 0 and is no defect of its own (the line is truncated, which is reported where it
    // belongs); a byte that is there and is not hexadecimal is the defect that makes the
    // line unrepairable.
    private parseByte(lineString: string, byteId: number): number {
        const value = SRecordLine.hexAt(lineString, byteId);
        if (value >= 0) {
            this._byteSum += value;
            return value;
        }
        if (SRecordLine.byteAt(lineString, byteId) >= 0 && this._badByteIndex < 0) {
            this._badByteIndex = byteId;
        }
        return 0;
    }

    // Read only, without accumulating (the checksum itself is not part of the sum)
    private peekByte(lineString: string, byteId: number): number {
        const value = SRecordLine.hexAt(lineString, byteId);
        return value >= 0 ? value : NaN;
    }

    // The header (count + address) and the checksum position must really be present
    // and hexadecimal, otherwise the line cannot be repaired safely: it is reported
    // as invalid and must never be rewritten.
    private _malformed(lineString: string): boolean {
        const dataStart = 1 + this._addrBytes;
        for (let i = 0; i < dataStart; i++) {
            if (SRecordLine.hexAt(lineString, i) < 0) {
                return true;
            }
        }
        const chkIndex = dataStart + this.nbData;
        if (SRecordLine.byteAt(lineString, chkIndex) >= 0 && SRecordLine.hexAt(lineString, chkIndex) < 0) {
            // The only field that is read without accumulating (peekByte), so it is the
            // one position that has to be noted here rather than in parseByte.
            if (this._badByteIndex < 0) {
                this._badByteIndex = chkIndex;
            }
            return true;
        }
        return this._badByteIndex >= 0;
    }

    public isHeader(): boolean {
        return this._correctHdr && this.rcType === TYPES.HEADER;
    }

    public isData(): boolean {
        return this._correctHdr && this._isData;
    }

    public isCount(): boolean {
        return this._correctHdr && this._isCount;
    }

    public isStartAddress(): boolean {
        return this._correctHdr && this._isStartAddress;
    }

    public size(): number {
        if (this.isData()) {
            return this.nbData;
        }

        return 0;
    }

    public startAddress(): number {
        if (this.isStartAddress()) {
            return this.address;
        }

        return 0;
    }

    // Number of data bytes really present on the line. A truncated (broken) record
    // declares more data than it carries, so this can be smaller than nbData.
    private dataPresent(): number {
        return Math.min(this.nbData, this.data.length);
    }

    public charToAddress(character: number): number {
        if (this.isData()) {
            const offset = 2 + 2 * (1 + this._addrBytes);
            let relative = (character - offset) / 2;
            if (relative >= 0) {
                relative = Math.trunc(relative)
                if (relative < this.dataPresent()) {
                    return relative + this.address;
                }
            }
        }

        return -1;
    }

    // Locates the character holding the byte at the given address. An address whose
    // byte is not really on the line returns -1: VS Code does not clamp an assigned
    // position, so reporting a match past the end of the line would park the cursor
    // on a character that does not exist.
    public addressToChar(address: number): number {
        if (this.isData()) {
            const offset = 2 + 2 * (1 + this._addrBytes);
            const lowRange = this.address;
            const highRange = lowRange + this.dataPresent() - 1;
            if (lowRange <= address && address <= highRange) {
                return ((address - lowRange) * 2) + offset;
            }
        }

        return -1;
    }
    private calcChecksum(): number {
        return (255 - (this._byteSum & 0xFF)) & 0xFF;
    }

    // The criterion is the file format, not the editor: an S-record file is a run of
    // record lines and nothing else. GNU binutils (bfd/srec.c; objcopy 2.36.1 and
    // 2.30, reading a file binutils had written itself, both agreeing) rejects a line
    // of only whitespace, rejects a space in front of or behind a record, and rejects
    // a blank line anywhere inside the file. So a line has to be a record here, and a
    // line holding nothing is not one: it is reported like any other line that is no
    // record, with no message of its own.
    //
    // The single exemption is positional and belongs to the document rather than to a
    // line: a file ending with a line break shows the editor an empty line after its
    // last record, and that is the one place binutils tolerates it. See
    // SRecordLineCache.isInvalidAt and the scan in SRecordDocument._refreshMarkers, which
    // skip an empty line only while it is the last line of the document.
    public isInvalid(): boolean {
        return !this._correctHdr;
    }

    /** true when the line holds no character at all. */
    public isEmpty(): boolean {
        return this._isEmptyLine;
    }

    /**
     * Why this line is not a sound record, or undefined when it is one.
     *
     * Every branch reads a fact the constructor really established and names the exact
     * characters it rests on, so a marker can cover the field that is wrong instead of
     * the whole line: nothing here is allowed to guess at a cause the parser did not
     * see. One line gets one report, the most serious thing wrong with it, found in the
     * order the record is read - a line can hold more than one defect.
     *
     * A line that is broken but repairable is reported too: being repairable says what
     * the repair command can do with it, not that the file is fine.
     */
    public issue(): SRecordIssue | undefined {
        const text = this._text;
        const length = text.length;
        const at = (start: number, end: number, message: string, warning: boolean = false): SRecordIssue => {
            return { message, warning, start, end };
        };

        if (this._correctHdr && !this.isBroken()) {
            // Header, length and checksum all say the same thing about this record.
            return undefined;
        }

        // What follows is a line that is no record at all: an error in the file, which
        // no reader accepts and which repair must never rewrite.
        if (this._isEmptyLine) {
            return at(0, 0, 'no record on this line');
        }
        const leading = /^\s*/.exec(text)![0]!;
        if (leading.length > 0) {
            // The format has no whitespace anywhere of its own, so a line of nothing
            // but whitespace and a record pushed in front by an indent both stop being
            // a record where the whitespace starts.
            if (leading.length === length) {
                return at(0, length, 'only whitespace on this line');
            }
            return at(0, leading.length, 'a record cannot start with whitespace');
        }
        // The constructor stops before reading a line too short for a header, so this names
        // the character on the line rather than the field it would have filled. It comes
        // before the length test because for three stray characters the reason the line is
        // no record is that it does not start with S, which says more than that it is also
        // too short to carry a byte count.
        const first = text.charAt(0);
        if (first !== 'S' && first !== 's') {
            return at(0, 1, 'does not start with S');
        }
        if (length < 4) {
            // 'S', 'S1', 'S11': the two characters that spell the byte count are not both
            // there, and the byte count is the first thing a record has to carry. The
            // marker covers the count characters that made it onto the line; when the
            // line stops before the count begins, it covers the last byte present.
            return at(length > 2 ? 2 : 0, length, 'no byte count on this line');
        }
        if (!Number.isFinite(this.rcType) || ADDR_BYTES[this.rcType] === undefined) {
            // A digit this extension has no address width for (S4) is a record type that
            // exists and is not handled; anything else is a type nobody defined.
            return Number.isFinite(this.rcType) ?
                at(0, 2, `record type "${text.substr(0, 2)}" is not supported`) :
                at(0, 2, `unknown record type "${text.substr(0, 2)}"`);
        }
        if (this._badByteIndex >= 0) {
            const start = 2 + 2 * this._badByteIndex;
            const end = Math.min(start + 2, length);
            if (this._badByteIndex === 0) {
                return at(start, end, 'byte count is not hexadecimal');
            }
            if (this._badByteIndex < 1 + this._addrBytes) {
                return at(start, end, 'address is not hexadecimal');
            }
            if (this._badByteIndex === 1 + this._addrBytes + this.nbData) {
                return at(start, end, 'checksum is not hexadecimal');
            }
            return at(start, end, 'data is not hexadecimal');
        }
        if (this.nbData < 0) {
            // A count below the address width the record type carries cannot describe a
            // record at all, and a count equal to that width fills the record with its
            // address and still leaves no byte for the checksum. Either way the count is
            // the field at fault, so the marker covers the count and the message names it.
            return this.nbData === -1 ?
                at(2, 4, 'the byte count leaves no room for a checksum') :
                at(2, 4, 'the byte count is smaller than the address this record type carries');
        }
        if (!this._correctHdr) {
            // Every byte that could be read parsed, and a count that is missing or
            // impossible has already been named above. The one thing left is that the
            // line stops before its address is over. The marker covers the address, so
            // it covers the address characters the line has; a line that stops right
            // behind its byte count has no address character, and is marked on that byte
            // count instead, which is the last byte it does have.
            return at(length > 4 ? 4 : 2, length,
                'the line ends inside the address of the record');
        }

        if (this._startCodeLower) {
            // Measured against GNU binutils 2.30 and 2.36.1: a record whose start code is a
            // lowercase s is not read at all - "Unexpected character `s' in S-record file" -
            // and one such line makes the whole file unrecognised. The marker covers the
            // character itself, and repair writes the record back the way the format has it.
            return at(0, 1, 'the start code is a lowercase s, which no reader accepts');
        }

        // A readable record that does not add up.
        const declared = 4 + 2 * this.byteCount;
        if (length < declared) {
            const missing = declared - length;
            if (missing % 2 !== 0) {
                return at(length - 1, length, 'the record ends in the middle of a byte');
            }
            // The count is legitimate here: it clears the minimum the record type needs,
            // and every byte on the line parsed. What is wrong is that the line stops
            // early, and a byte that was never written has no character of its own to
            // point at. The marker therefore sits on the last byte present, which is the
            // place the record would have carried on from. Both numbers are counted the
            // way the count byte counts, so the first one is the number the user can read
            // on the line and compare with.
            return at(Math.max(2, length - 2), length, `record declares ${this.byteCount} ` +
                `bytes after its count, the line ends after ${(length - 4) / 2}`);
        }
        if (this.checksum !== this.calcChecksum()) {
            return at(declared - 2, declared, 'checksum does not match the record');
        }
        if (length > declared) {
            // The record itself is complete: what follows it is not part of it, and
            // dropping it changes no byte of the record. That is the difference between
            // this and everything above, and the reason it is a warning.
            if (/^\s+$/.test(text.substring(declared))) {
                return at(declared, length, 'whitespace after the record', true);
            }
            return at(declared, length, 'characters after the record are not part of it', true);
        }
        return undefined;
    }

    // Only a line that can be safely repaired can be broken: an intact header with
    // inconsistent content (length not matching byteCount, or a wrong checksum).
    // Lines that cannot be parsed at all are covered by isInvalid().
    public isBroken(): boolean {
        if (!this._correctHdr) {
            return false;
        }
        // A lowercase start code is the one defect repair can fix that no reader tolerates
        // at all, so it makes the line broken (repairable) rather than invalid.
        return this._startCodeLower || !this._lengthMatches || this.checksum !== this.calcChecksum();
    }

    public repair(): boolean {
        if (!this._correctHdr) {
            return false;
        }

        // As promised in the README: pad the data up to the length declared by byteCount.
        // Padding with 0 does not affect _byteSum. The other direction cannot happen - the
        // constructor stops at nbData bytes - so no record ever carries more data than it
        // declares, and a slice here would have dropped bytes that _byteSum still counts.
        while (this.data.length < this.nbData) {
            this.data.push(0);
        }
        this.checksum = this.calcChecksum();
        return true;
    }

    private appendByte(str: string, byte: number): string {
        return str.concat((("00" + byte.toString(16)).substr(-2)));
    }

    public toString(): string {
        // Recompute byteCount from the bytes actually written so the emitted line is
        // consistent with the length it declares.
        const byteCount = 1 + this._addrBytes + this.data.length;

        let res = 'S';
        res = res.concat(this.rcType.toString());
        res = this.appendByte(res, byteCount);

        for (let i = this._addrBytes - 1; i >= 0; i--) {
            res = this.appendByte(res, (this.address >>> (i * 8)) & 0xFF);
        }

        for (let i = 0; i < this.data.length; i++) {
            res = this.appendByte(res, this.data[i]);
        }

        res = this.appendByte(res, this.checksum);
        return res.toUpperCase();
    }
}
