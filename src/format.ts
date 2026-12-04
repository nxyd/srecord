// Binary size label for the status bar. The previous implementation divided
// without rounding, so 1500 bytes was shown as "1.46484375 KB". Here the value
// is capped at two decimals, trailing zeros are dropped, and MB/GB are handled.
const KIB = 1024;
const MIB = 1024 * KIB;
const GIB = 1024 * MIB;

// Largest unit first, so that a size which rounds up to 1024 of one unit can be
// stated in the unit above it.
const UNITS: ReadonlyArray<{ size: number; name: string }> = [
    { size: GIB, name: 'GB' },
    { size: MIB, name: 'MB' },
    { size: KIB, name: 'KB' }
];

export function formatSize(bytes: number): string {
    if (!isFinite(bytes) || bytes < 0) {
        return '0 B';
    }
    if (bytes < KIB) {
        return `${bytes} B`;
    }

    for (let i = 0; i < UNITS.length; i++) {
        const unit = UNITS[i];
        if (bytes < unit.size) {
            continue;
        }
        const text = withDecimals(bytes / unit.size);
        // 1048575 bytes is 1023.999 KB, and two decimals turn that into "1024 KB", a
        // number the unit below never reaches. Such a size is stated in the unit above.
        if (text !== '1024' || i === 0) {
            return `${text} ${unit.name}`;
        }
        const above = UNITS[i - 1];
        return `${withDecimals(bytes / above.size)} ${above.name}`;
    }

    return `${bytes} B`;
}

function withDecimals(value: number): string {
    // 1.46484375 -> "1.46", 2.00 -> "2"
    return value.toFixed(2).replace(/\.?0+$/, '');
}
