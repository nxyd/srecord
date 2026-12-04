import { ADDR_BYTES, SRecordLine } from './srecLine';

/**
 * A single textual change, in the coordinates VS Code reports: the replaced region
 * is expressed in the document as it was *before* the change.
 */
export interface LineChange {
    startLine: number;
    startChar: number;
    endLine: number;
    endChar: number;
    text: string;
}

/**
 * Where the change ended up once it was applied, and how many lines it produced.
 */
export interface AppliedChange {
    startLine: number;
    count: number;
    /** true when the number of lines changed, i.e. lines below moved */
    structural: boolean;
}

// What a line is made of, as bits, so that a line costs one byte instead of one object.
// Set for every line that is no record, an empty line included: whether such a line is
// reported depends on where it sits, which is decided when it is read, see isInvalidAt.
const FLAG_INVALID = 1;
const FLAG_BROKEN = 2;
const FLAG_DATA = 4;
const FLAG_START_ADDRESS = 8;

// Bytes kept per line: flags, address length, data bytes present, data byte count,
// and the address itself. Measured in a real VS Code instance on a 100000 record file,
// keeping one SRecordLine per line instead costs 283 B/line (S1) to 420 B/line (S3):
// 40 MB to 60 MB for such a file, on top of the text the editor already holds.
// The arrays below cost 0.8 MB for the same file, and the same amount whatever the
// records carry, because none of them depends on the number of data bytes.
const BYTES_PER_LINE = 8;

/**
 * The lines of a document and what was understood from them, kept up to date
 * incrementally.
 *
 * Two separate problems are solved here, and they pull in opposite directions:
 *
 * - Re-parsing a whole file is not cheap: 100000 records take about 82 ms in the
 *   extension host (measured in a real VS Code instance), and doing that on every
 *   keystroke is what made editing a large image file sluggish. Only the lines a
 *   change actually produced are re-parsed; everything else is carried over.
 * - Keeping the result of a parse as one object per line costs more memory than the
 *   text itself, several times over. So the parsed record is transient: it is used to
 *   fill fixed size arrays and then dropped. What survives is the handful of numbers
 *   the extension really asks a line about.
 *
 * This class deliberately knows nothing about VS Code so that it can be tested
 * against a full rebuild, which is the contract every method has to honour: after any
 * sequence of changes, the content and every derived answer must be what rebuilding
 * from the resulting lines would produce.
 */
export class SRecordLineCache {
    private _texts: string[] = [];

    // One entry per line, all kept in step with one another.
    private _flags: Uint8Array = new Uint8Array(0);
    // Address field length of the record (ADDR_BYTES of its type), 0 when there is none.
    private _addrBytes: Uint8Array = new Uint8Array(0);
    // Data bytes really present on the line, and the number of data bytes the record
    // declares. Both are at most 253, because a byte count is one byte and the address
    // and the checksum take the rest.
    private _dataLengths: Uint8Array = new Uint8Array(0);
    private _sizes: Uint8Array = new Uint8Array(0);
    // Store the address as signed, read it back unsigned: the field is up to 4 bytes and
    // answers about it are computed in double precision, exactly as they were before.
    private _addresses: Int32Array = new Int32Array(0);

    private _size: number = 0;
    private _numInvalid: number = 0;
    private _numBroken: number = 0;
    private _startAddress: number = -1;
    // Index of the line the start address was taken from. The last S7/S8/S9 record of
    // the file wins, which is what a forward scan produces.
    private _startAddressLine: number = -1;

    constructor(texts: readonly string[] = []) {
        this.rebuild(texts);
    }

    /** Discards everything and parses every line again. */
    public rebuild(texts: readonly string[]): void {
        this._texts = texts.slice();

        const count = texts.length;
        this._flags = new Uint8Array(count);
        this._addrBytes = new Uint8Array(count);
        this._dataLengths = new Uint8Array(count);
        this._sizes = new Uint8Array(count);
        this._addresses = new Int32Array(count);
        this._size = 0;
        this._numInvalid = 0;
        this._numBroken = 0;
        this._startAddress = -1;
        this._startAddressLine = -1;

        for (let i = 0; i < count; i++) {
            // The record exists only for the duration of this call.
            this._store(i, new SRecordLine(texts[i]));
            if (this._flags[i]! & FLAG_START_ADDRESS) {
                // The last S7/S8/S9 record of the file wins.
                this._startAddress = this._addresses[i]! >>> 0;
                this._startAddressLine = i;
            }
        }
    }

    public get length(): number {
        return this._texts.length;
    }

    /** Total number of data bytes, as reported by size() of every line. */
    public get size(): number {
        return this._size;
    }

    /**
     * The number of lines to be reported, which is what the status bar shows. What is
     * kept up to date incrementally is the raw count, an empty line counted like any
     * other line that is no record; the exemption of the document's last line is taken
     * off here, so the incremental bookkeeping never has to notice a line moving.
     */
    public get numInvalid(): number {
        const last = this._flags.length - 1;
        if (last >= 0 && (this._flags[last]! & FLAG_INVALID) !== 0 &&
            this._texts[last]!.length === 0) {
            return this._numInvalid - 1;
        }
        return this._numInvalid;
    }

    /**
     * Lines that are a readable record which does not add up: a checksum that misses, a
     * length that contradicts its own count, junk behind the record. They get a marker
     * like any other defect and the repair command can take them, but they are not
     * counted as invalid - what the status bar answers is how many lines cannot be a
     * record at all.
     */
    public get numBroken(): number {
        return this._numBroken;
    }

    /** Start address of the last S7/S8/S9 record, or -1 when there is none. */
    public get startAddress(): number {
        return this._startAddress;
    }

    /**
     * Bytes held by the per line state itself, excluding the line texts, which the
     * editor owns anyway. It is a multiple of the line count and depends on nothing
     * else: a file of wide S3 records costs exactly what a file of S1 records costs.
     */
    public get retainedRecordBytes(): number {
        return this._flags.byteLength + this._addrBytes.byteLength +
            this._dataLengths.byteLength + this._sizes.byteLength +
            this._addresses.byteLength;
    }

    public get bytesPerLine(): number {
        return BYTES_PER_LINE;
    }

    /** The exact line text the state below was derived from. */
    public textAt(index: number): string | undefined {
        if (index < 0 || index >= this._texts.length) {
            return undefined;
        }
        return this._texts[index];
    }

    /**
     * Whether this line is to be reported. An empty line is a line that is no record,
     * so it is invalid like any other - everywhere except at the very end of the
     * document, where a file that ends with a line break leaves the editor an empty
     * line which the format tolerates. The answer is worked out from the text on read
     * instead of being stored, so appending a line moves the exemption by itself and
     * no line has to be parsed again because of it.
     */
    public isInvalidAt(index: number): boolean {
        if (!this._flagAt(index, FLAG_INVALID)) {
            return false;
        }
        if (index === this._flags.length - 1 && this._texts[index]!.length === 0) {
            return false;
        }
        return true;
    }

    public isBrokenAt(index: number): boolean {
        return this._flagAt(index, FLAG_BROKEN);
    }

    public isDataAt(index: number): boolean {
        return this._flagAt(index, FLAG_DATA);
    }

    public isStartAddressAt(index: number): boolean {
        return this._flagAt(index, FLAG_START_ADDRESS);
    }

    /** Data bytes this line contributes to the total size. */
    public sizeAt(index: number): number {
        if (index < 0 || index >= this._sizes.length) {
            return 0;
        }
        return this._sizes[index]!;
    }

    /**
     * The record on a line, parsed again on the spot.
     *
     * Nothing is kept: a caller that needs a record has to ask for it each time and pays
     * one parse. Repair does exactly that, and only for the lines it is about to
     * rewrite. Anything cheaper has to go through the answers above instead.
     */
    public parseLineAt(index: number): SRecordLine | undefined {
        const text = this.textAt(index);
        if (text === undefined) {
            return undefined;
        }
        return new SRecordLine(text);
    }

    /**
     * Applies one change and re-parses only the lines it produced.
     *
     * Returns undefined when the change could not be trusted (coordinates out of range,
     * or a carriage return that is not part of a CRLF pair). Callers must then rebuild:
     * declining is always safe, guessing is not.
     */
    public applyChange(change: LineChange): AppliedChange | undefined {
        const startLine = change.startLine;
        const endLine = change.endLine;
        if (!Number.isInteger(startLine) || !Number.isInteger(endLine) ||
            !Number.isInteger(change.startChar) || !Number.isInteger(change.endChar)) {
            return undefined;
        }
        if (startLine < 0 || endLine < startLine || endLine >= this._texts.length) {
            return undefined;
        }
        if (change.startChar < 0 || change.startChar > this._texts[startLine].length) {
            return undefined;
        }
        if (change.endChar < 0 || change.endChar > this._texts[endLine].length) {
            return undefined;
        }
        // A document that stores CRLF reports the line break it inserted as CRLF -
        // measured in a real instance: eol=CRLF, and the change text of one inserted
        // newline was "\r\n". The cache works in the editor's coordinates, where a line
        // holds no line break at all, so the pair is normalised here. Refusing it made
        // every newline typed into a CRLF file - the shape of every file written by a
        // Windows tool chain - re-parse the whole document, which is the cost this cache
        // exists to remove.
        const text = change.text.replace(/\r\n/g, '\n');
        if (text.indexOf('\r') >= 0) {
            // A carriage return that is not part of a CRLF pair is not a line break the
            // text model produces; declining costs a rebuild and never correctness.
            return undefined;
        }

        const removedCount = endLine - startLine + 1;
        const pieces = (this._texts[startLine].slice(0, change.startChar) +
            text +
            this._texts[endLine].slice(change.endChar)).split('\n');

        const count = pieces.length;
        const flags = new Uint8Array(count);
        const addrBytes = new Uint8Array(count);
        const dataLengths = new Uint8Array(count);
        const sizes = new Uint8Array(count);
        const addresses = new Int32Array(count);

        let addedSize = 0;
        let addedInvalid = 0;
        let addedBroken = 0;
        let introducesStartAddress = false;

        for (let i = 0; i < count; i++) {
            const line = new SRecordLine(pieces[i]);
            let flagsOfLine = 0;
            if (line.isInvalid()) {
                flagsOfLine |= FLAG_INVALID;
            }
            if (line.isBroken()) {
                flagsOfLine |= FLAG_BROKEN;
            }
            if (line.isData()) {
                flagsOfLine |= FLAG_DATA;
            }
            if (line.isStartAddress()) {
                flagsOfLine |= FLAG_START_ADDRESS;
            }

            flags[i] = flagsOfLine;
            addrBytes[i] = ADDR_BYTES[line.rcType] | 0;
            dataLengths[i] = line.data.length;
            sizes[i] = line.size();
            addresses[i] = line.address | 0;

            addedSize += sizes[i]!;
            if (flagsOfLine & FLAG_INVALID) {
                addedInvalid++;
            }
            if (flagsOfLine & FLAG_BROKEN) {
                addedBroken++;
            }
            if (flagsOfLine & FLAG_START_ADDRESS) {
                introducesStartAddress = true;
            }
        }

        for (let i = startLine; i <= endLine; i++) {
            this._size -= this._sizes[i]!;
            if (this._flags[i]! & FLAG_INVALID) {
                this._numInvalid--;
            }
            if (this._flags[i]! & FLAG_BROKEN) {
                this._numBroken--;
            }
        }

        replaceAt(this._texts, startLine, removedCount, pieces);
        if (count === removedCount) {
            // Nothing moved: write over the lines that changed and keep the rest.
            this._flags.set(flags, startLine);
            this._addrBytes.set(addrBytes, startLine);
            this._dataLengths.set(dataLengths, startLine);
            this._sizes.set(sizes, startLine);
            this._addresses.set(addresses, startLine);
        } else {
            // Lines moved: a block copy, never a re-parse of what did not change.
            this._flags = spliceBytes(this._flags, startLine, removedCount, flags);
            this._addrBytes = spliceBytes(this._addrBytes, startLine, removedCount, addrBytes);
            this._dataLengths = spliceBytes(this._dataLengths, startLine, removedCount, dataLengths);
            this._sizes = spliceBytes(this._sizes, startLine, removedCount, sizes);
            this._addresses = spliceInts(this._addresses, startLine, removedCount, addresses);
        }

        this._size += addedSize;
        this._numInvalid += addedInvalid;
        this._numBroken += addedBroken;

        if (this._startAddressLine >= startLine && this._startAddressLine <= endLine) {
            // The record the start address came from is gone or was rewritten.
            this._rescanStartAddress();
        } else if (introducesStartAddress) {
            // A new S7/S8/S9 record may sit behind the previous winner.
            this._rescanStartAddress();
        } else if (this._startAddressLine > endLine) {
            this._startAddressLine += count - removedCount;
        }

        return {
            startLine: startLine,
            count: count,
            structural: count !== removedCount
        };
    }

    /**
     * Locates the character holding the byte at the given address. An address whose
     * byte is not on the line gives -1, exactly as SRecordLine.addressToChar does.
     */
    public addressToCharAt(index: number, address: number): number {
        if (!this.isDataAt(index)) {
            return -1;
        }
        const offset = 2 + 2 * (1 + this._addrBytes[index]!);
        const lowRange = this._addresses[index]! >>> 0;
        const highRange = lowRange + this._dataLengths[index]! - 1;
        if (lowRange <= address && address <= highRange) {
            return ((address - lowRange) * 2) + offset;
        }
        return -1;
    }

    /**
     * The address of the byte whose characters the cursor sits on, or -1.
     */
    public charToAddressAt(index: number, character: number): number {
        if (!this.isDataAt(index)) {
            return -1;
        }
        const offset = 2 + 2 * (1 + this._addrBytes[index]!);
        let relative = (character - offset) / 2;
        if (relative < 0) {
            return -1;
        }
        relative = Math.trunc(relative);
        if (relative >= this._dataLengths[index]!) {
            return -1;
        }
        return relative + (this._addresses[index]! >>> 0);
    }

    private _flagAt(index: number, flag: number): boolean {
        if (index < 0 || index >= this._flags.length) {
            return false;
        }
        return (this._flags[index]! & flag) !== 0;
    }

    private _store(index: number, line: SRecordLine): void {
        let flags = 0;
        if (line.isInvalid()) {
            flags |= FLAG_INVALID;
        }
        if (line.isBroken()) {
            flags |= FLAG_BROKEN;
        }
        if (line.isData()) {
            flags |= FLAG_DATA;
        }
        if (line.isStartAddress()) {
            flags |= FLAG_START_ADDRESS;
        }
        this._flags[index] = flags;
        this._addrBytes[index] = ADDR_BYTES[line.rcType] | 0;
        this._dataLengths[index] = line.data.length;
        this._sizes[index] = line.size();
        this._addresses[index] = line.address | 0;

        this._size += this._sizes[index]!;
        if (flags & FLAG_INVALID) {
            this._numInvalid++;
        }
        if (flags & FLAG_BROKEN) {
            this._numBroken++;
        }
    }

    private _rescanStartAddress(): void {
        this._startAddress = -1;
        this._startAddressLine = -1;
        for (let i = 0; i < this._flags.length; i++) {
            if (this._flags[i]! & FLAG_START_ADDRESS) {
                this._startAddress = this._addresses[i]! >>> 0;
                this._startAddressLine = i;
            }
        }
    }
}

/**
 * Array.splice with the replacement list spread as arguments overflows the stack once
 * a change produces many lines (pasting a whole image). This variant never spreads:
 * it removes, grows, and slides the tail out of the way by hand.
 */
function replaceAt<T>(target: T[], start: number, deleteCount: number, items: T[]): void {
    if (items.length <= 512) {
        target.splice(start, deleteCount, ...items);
        return;
    }

    // Removing first leaves head and tail next to each other in the right order;
    // splice returns the removed elements, which are not the tail.
    target.splice(start, deleteCount);
    const tailStart = start;
    const tailLength = target.length - tailStart;
    const tailTarget = tailStart + items.length;
    target.length = tailTarget + tailLength;

    // Backwards, so that no element is overwritten before it has been copied.
    for (let i = tailLength - 1; i >= 0; i--) {
        target[tailTarget + i] = target[tailStart + i]!;
    }
    for (let i = 0; i < items.length; i++) {
        target[tailStart + i] = items[i]!;
    }
}

// Typed arrays have a fixed length, so a change that alters the line count needs a new
// one. Copying 100000 lines this way is a plain memory move, far cheaper than parsing
// them again, and it is what keeps the answers of the lines below a change intact.
function spliceBytes(source: Uint8Array, start: number, deleteCount: number,
    added: Uint8Array): Uint8Array {
    const target = new Uint8Array(source.length - deleteCount + added.length);
    target.set(source.subarray(0, start), 0);
    target.set(added, start);
    target.set(source.subarray(start + deleteCount), start + added.length);
    return target;
}

function spliceInts(source: Int32Array, start: number, deleteCount: number,
    added: Int32Array): Int32Array {
    const target = new Int32Array(source.length - deleteCount + added.length);
    target.set(source.subarray(0, start), 0);
    target.set(added, start);
    target.set(source.subarray(start + deleteCount), start + added.length);
    return target;
}
