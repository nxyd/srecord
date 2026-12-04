// Address parsing for S-record records. Kept free of the vscode import so it can
// be unit tested directly.
export function parseAddress(value: string): number | undefined {
    const trimmed = value.trim();
    const digits = /^0[xX]/.test(trimmed) ? trimmed.substr(2) : trimmed;

    // An address field is at most 4 bytes; empty, non hexadecimal and overlong
    // input is a format error.
    if (digits.length === 0 || digits.length > 8 || !/^[0-9A-Fa-f]+$/.test(digits)) {
        return undefined;
    }

    return parseInt(digits, 16);
}
