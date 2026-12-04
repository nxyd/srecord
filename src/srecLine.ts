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
    private _badByte: boolean;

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
        this._badByte = false;

        // At least "S" + type + byte count is needed to have a header
        if (lineString.length < 4) {
            return;
        }

        this.startCode = lineString.charAt(0);
        this.rcType = parseInt(lineString.charAt(1), 10);
        this._addrBytes = ADDR_BYTES[this.rcType];
        // Reading is case tolerant: "s1..." is the same record as "S1...". Every
        // hexadecimal field was already accepted in either case, so the start code was
        // the only place where case mattered: a fully lowercase file was reported as
        // entirely invalid, while a lowercase record with an uppercase "S" parsed fine.
        // Records are still written back in uppercase (see toString()).
        if ((this.startCode !== 'S' && this.startCode !== 's') ||
            !Number.isFinite(this.rcType) ||
            this._addrBytes === undefined) {
            return;
        }

        this.byteCount = this.parseByte(lineString, 0);
        // byteCount does not include itself: address bytes + data bytes + checksum
        this.nbData = this.byteCount - this._addrBytes - 1;
        if (!Number.isFinite(this.byteCount) || this.nbData < 0) {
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

    private hexByte(lineString: string, byteId: number): string {
        return lineString.substr(2 + 2 * byteId, 2);
    }

    // Read one byte and add it to the checksum sum; out of range yields 0, a present
    // but non hexadecimal value marks the line as unrepairable
    private parseByte(lineString: string, byteId: number): number {
        const field = this.hexByte(lineString, byteId);
        if (field.length < 2) {
            return 0;
        }
        if (!/^[0-9A-Fa-f]{2}$/.test(field)) {
            this._badByte = true;
            return 0;
        }
        const res = parseInt(field, 16);
        this._byteSum += res;
        return res;
    }

    // Read only, without accumulating (the checksum itself is not part of the sum)
    private peekByte(lineString: string, byteId: number): number {
        const field = this.hexByte(lineString, byteId);
        if (field.length < 2 || !/^[0-9A-Fa-f]{2}$/.test(field)) {
            return NaN;
        }
        return parseInt(field, 16);
    }

    // The header (count + address) and the checksum position must really be present
    // and hexadecimal, otherwise the line cannot be repaired safely: it is reported
    // as invalid and must never be rewritten.
    private _malformed(lineString: string): boolean {
        const dataStart = 1 + this._addrBytes;
        for (let i = 0; i < dataStart; i++) {
            if (this.hexByte(lineString, i).length < 2 || !/^[0-9A-Fa-f]{2}$/.test(this.hexByte(lineString, i))) {
                return true;
            }
        }
        const chkField = this.hexByte(lineString, dataStart + this.nbData);
        if (chkField.length === 2 && !/^[0-9A-Fa-f]{2}$/.test(chkField)) {
            return true;
        }
        if (this._badByte) {
            return true;
        }
        return false;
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

    public isInvalid(): boolean {
        return !this._isEmptyLine && !this._correctHdr;
    }

    // Only a line that can be safely repaired can be broken: an intact header with
    // inconsistent content (length not matching byteCount, or a wrong checksum).
    // Lines that cannot be parsed at all are covered by isInvalid().
    public isBroken(): boolean {
        if (!this._correctHdr) {
            return false;
        }
        return !this._lengthMatches || this.checksum !== this.calcChecksum();
    }

    public repair(): boolean {
        if (!this._correctHdr) {
            return false;
        }

        if (this.data.length < this.nbData) {
            // As promised in the README: pad the data up to the length declared by
            // byteCount. Padding with 0 does not affect _byteSum.
            while (this.data.length < this.nbData) {
                this.data.push(0);
            }
        } else if (this.data.length > this.nbData) {
            this.data = this.data.slice(0, this.nbData);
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
