import * as assert from 'assert';
import * as fs from 'fs';
import * as path from 'path';
import * as onig from 'vscode-oniguruma';
import * as vsctm from 'vscode-textmate';
import { ADDR_BYTES } from '../srecLine';

// Compiled to out/src/test/highlight.test.js, three levels down from the repository root
const ROOT = path.resolve(__dirname, '..', '..', '..');
const WASM = path.join(ROOT, 'node_modules', 'vscode-oniguruma', 'release', 'onig.wasm');

// The scopes the grammar puts on a record, by the name of the field they are about.
const TYPE = 'keyword.other.record-type.srecord';
const COUNT = 'constant.numeric.hex.byte-count.srecord';
const ADDRESS = 'variable.other.address.srecord';
const DATA = 'string.unquoted.data.srecord';
const CHECKSUM = 'entity.name.class.checksum.srecord';
const START = 'invalid.illegal.start-code.srecord';
const INDENT = 'invalid.illegal.indentation.srecord';
const BADCOUNT = 'invalid.illegal.byte-count.srecord';
const BADTYPE = 'invalid.illegal.record-type.srecord';

interface Run {
    text: string;
    scope: string;
}

// A line and the scopes it must be read as, in order. An empty scope is text the grammar
// says nothing about: the character at fault, or what trails a record.
type Case = [string, Run[]];

const CASES: Case[] = [
    // one record of every type the format defines an address width for
    ['S00600004844521B', [
        { text: 'S0', scope: TYPE }, { text: '06', scope: COUNT }, { text: '0000', scope: ADDRESS },
        { text: '484452', scope: DATA }, { text: '1B', scope: CHECKSUM }]],
    ['S1130000285F245F2212226A000424290008237C2A', [
        { text: 'S1', scope: TYPE }, { text: '13', scope: COUNT }, { text: '0000', scope: ADDRESS },
        { text: '285F245F2212226A000424290008237C', scope: DATA }, { text: '2A', scope: CHECKSUM }]],
    ['S20C123456AABBCCDDEEFF00114B', [
        { text: 'S2', scope: TYPE }, { text: '0C', scope: COUNT }, { text: '123456', scope: ADDRESS },
        { text: 'AABBCCDDEEFF0011', scope: DATA }, { text: '4B', scope: CHECKSUM }]],
    ['S30D00001234AABBCCDDEEFF0011A0', [
        { text: 'S3', scope: TYPE }, { text: '0D', scope: COUNT }, { text: '00001234', scope: ADDRESS },
        { text: 'AABBCCDDEEFF0011', scope: DATA }, { text: 'A0', scope: CHECKSUM }]],
    ['S5030005F7', [
        { text: 'S5', scope: TYPE }, { text: '03', scope: COUNT }, { text: '0005', scope: ADDRESS },
        { text: 'F7', scope: CHECKSUM }]],
    ['S604000000FB', [
        { text: 'S6', scope: TYPE }, { text: '04', scope: COUNT }, { text: '000000', scope: ADDRESS },
        { text: 'FB', scope: CHECKSUM }]],
    ['S70500001234B4', [
        { text: 'S7', scope: TYPE }, { text: '05', scope: COUNT }, { text: '00001234', scope: ADDRESS },
        { text: 'B4', scope: CHECKSUM }]],
    ['S804000000FB', [
        { text: 'S8', scope: TYPE }, { text: '04', scope: COUNT }, { text: '000000', scope: ADDRESS },
        { text: 'FB', scope: CHECKSUM }]],
    ['S9030000FC', [
        { text: 'S9', scope: TYPE }, { text: '03', scope: COUNT }, { text: '0000', scope: ADDRESS },
        { text: 'FC', scope: CHECKSUM }]],

    // a line that still carries its carriage return, as a host that hands over the raw
    // line would: the record is whole, and only the carriage return has no scope
    ['S1130000285F245F2212226A000424290008237C2A\r', [
        { text: 'S1', scope: TYPE }, { text: '13', scope: COUNT }, { text: '0000', scope: ADDRESS },
        { text: '285F245F2212226A000424290008237C', scope: DATA }, { text: '2A', scope: CHECKSUM },
        { text: '\r', scope: '' }]],

    // a lowercase start code: the record keeps the colouring of the record it is, and the
    // one character no reader accepts is the one that is marked
    ['s1130000285F245F2212226A000424290008237C2A', [
        { text: 's', scope: START }, { text: '1', scope: TYPE }, { text: '13', scope: COUNT },
        { text: '0000', scope: ADDRESS },
        { text: '285F245F2212226A000424290008237C', scope: DATA }, { text: '2A', scope: CHECKSUM }]],

    // a byte count that leaves no room for a checksum: the fields it does have are
    // coloured, and no checksum is claimed for a character that cannot be one
    ['S1020000FD', [
        { text: 'S1', scope: TYPE }, { text: '02', scope: BADCOUNT }, { text: '0000', scope: ADDRESS },
        { text: 'FD', scope: DATA }]],

    // a field that is not hexadecimal: the record is coloured up to the character that
    // stopped it, and the rest of the line is left alone
    ['S1GG0030285F245F2212226A000424290008237CFA', [
        { text: 'S1', scope: TYPE }, { text: 'GG', scope: BADCOUNT },
        { text: '0030285F245F2212226A000424290008237CFA', scope: '' }]],
    ['S1G30000FC', [
        { text: 'S1', scope: TYPE }, { text: 'G3', scope: BADCOUNT }, { text: '0000FC', scope: '' }]],
    ['S13G0000FC', [
        { text: 'S1', scope: TYPE }, { text: '3G', scope: BADCOUNT }, { text: '0000FC', scope: '' }]],
    ['S13', [{ text: 'S1', scope: TYPE }, { text: '3', scope: BADCOUNT }]],
    ['S113003', [
        { text: 'S1', scope: TYPE }, { text: '13', scope: COUNT },
        { text: '00', scope: ADDRESS }, { text: '3', scope: '' }]],
    ['S11300GG285F245F2212226A000424290008237C2A', [
        { text: 'S1', scope: TYPE }, { text: '13', scope: COUNT }, { text: '00', scope: ADDRESS },
        { text: 'GG285F245F2212226A000424290008237C2A', scope: '' }]],
    ['S1130030282G245F2212226A000424290008237CFA', [
        { text: 'S1', scope: TYPE }, { text: '13', scope: COUNT }, { text: '0030', scope: ADDRESS },
        { text: '28', scope: DATA }, { text: '2G245F2212226A000424290008237CFA', scope: '' }]],
    ['S1130030285F245F2212226A000424290008237CGG', [
        { text: 'S1', scope: TYPE }, { text: '13', scope: COUNT }, { text: '0030', scope: ADDRESS },
        { text: '285F245F2212226A000424290008237C', scope: DATA }, { text: 'GG', scope: '' }]],

    // a line that stops in the middle of a byte cannot carry a checksum, so none is claimed
    ['S1130030285F245F2212226A000424290008237CF', [
        { text: 'S1', scope: TYPE }, { text: '13', scope: COUNT }, { text: '0030', scope: ADDRESS },
        { text: '285F245F2212226A000424290008237C', scope: DATA }, { text: 'F', scope: '' }]],
    ['S20C123456AABBCCDDEEFF00114', [
        { text: 'S2', scope: TYPE }, { text: '0C', scope: COUNT }, { text: '123456', scope: ADDRESS },
        { text: 'AABBCCDDEEFF0011', scope: DATA }, { text: '4', scope: '' }]],
    ['S30D00001234AABBCCDDEEFF0011A', [
        { text: 'S3', scope: TYPE }, { text: '0D', scope: COUNT }, { text: '00001234', scope: ADDRESS },
        { text: 'AABBCCDDEEFF0011', scope: DATA }, { text: 'A', scope: '' }]],

    // A whole data byte on a short line does not occupy the declared checksum position.
    ['S1130030285F245F2212226A000424290008237C', [
        { text: 'S1', scope: TYPE }, { text: '13', scope: COUNT }, { text: '0030', scope: ADDRESS },
        { text: '285F245F2212226A000424290008237C', scope: DATA }]],

    // characters that trail a whole record are not part of it
    ['S1130030285F245F2212226A000424290008237CFAZZ', [
        { text: 'S1', scope: TYPE }, { text: '13', scope: COUNT }, { text: '0030', scope: ADDRESS },
        { text: '285F245F2212226A000424290008237C', scope: DATA }, { text: 'FA', scope: CHECKSUM },
        { text: 'ZZ', scope: '' }]],
    ['S9030000FC \t', [
        { text: 'S9', scope: TYPE }, { text: '03', scope: COUNT }, { text: '0000', scope: ADDRESS },
        { text: 'FC', scope: CHECKSUM }, { text: ' \t', scope: '' }]],

    // not a record at all, and the character that says so
    ['S4030000FC', [{ text: 'S4', scope: BADTYPE }, { text: '030000FC', scope: '' }]],
    ['SX130000285F', [{ text: 'SX', scope: BADTYPE }, { text: '130000285F', scope: '' }]],
    ['S', [{ text: 'S', scope: BADTYPE }]],
    [' S1130000285F245F2212226A000424290008237C2A', [
        { text: ' ', scope: INDENT }, { text: 'S1130000285F245F2212226A000424290008237C2A', scope: '' }]],
    ['XX130000285F', [{ text: 'X', scope: START }, { text: 'X130000285F', scope: '' }]],
    ['   ', [{ text: '   ', scope: INDENT }]],

    // nothing on the line is nothing to colour
    ['', []]
];

let grammar: vsctm.IGrammar;
let registry: vsctm.Registry;

function readManifest(): any {
    return JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
}

function contributedGrammar(): any {
    return readManifest().contributes.grammars[0];
}

// The scope the grammar names itself, read once: it is the first scope of every token.
const ROOT_SCOPE: string = contributedGrammar().scopeName;

// The scope of every character of the line, as the engine reports it: the deepest scope
// that covers the character, or an empty string when the grammar says nothing about it.
function scopesOf(line: string): string[] {
    const root = ROOT_SCOPE;
    const scopes: string[] = [];
    for (let i = 0; i < line.length; i++) {
        scopes.push('');
    }
    for (const token of grammar.tokenizeLine(line, vsctm.INITIAL).tokens) {
        const names = token.scopes.filter((scope) => scope !== root);
        const deepest = names.length > 0 ? names[names.length - 1] : '';
        for (let i = token.startIndex; i < Math.min(token.endIndex, line.length); i++) {
            scopes[i] = deepest;
        }
    }
    return scopes;
}

describe('srecord highlighting', function (): void {

    before(async function (): Promise<void> {
        // The engine is a WebAssembly build of Oniguruma, the regular expression library
        // the editor uses; it has to be handed the module from the installed package.
        const wasm = fs.readFileSync(WASM);
        await onig.loadWASM(wasm.buffer.slice(wasm.byteOffset, wasm.byteOffset + wasm.byteLength) as ArrayBuffer);

        const contributed = contributedGrammar();
        const source = fs.readFileSync(path.join(ROOT, contributed.path.replace(/^\.\//, '')), 'utf8');
        registry = new vsctm.Registry({
            onigLib: Promise.resolve({
                createOnigScanner: (patterns: string[]) => new onig.OnigScanner(patterns),
                createOnigString: (content: string) => new onig.OnigString(content)
            }),
            loadGrammar: (scopeName: string) => Promise.resolve(
                scopeName === contributed.scopeName
                    ? vsctm.parseRawGrammar(source, 's19.tmLanguage.json')
                    : null)
        });
        const loaded = await registry.loadGrammar(contributed.scopeName);
        assert.ok(loaded, `the grammar ${contributed.scopeName} must load`);
        grammar = loaded!;
    });

    it('colours every shape of line the way the extension describes it', function (): void {
        for (const [line, runs] of CASES) {
            const scopes = scopesOf(line);
            let offset = 0;
            for (const run of runs) {
                assert.strictEqual(line.substr(offset, run.text.length), run.text,
                    `${JSON.stringify(line)}: the expectation does not describe the line at ${offset}`);
                for (let i = offset; i < offset + run.text.length; i++) {
                    assert.strictEqual(scopes[i], run.scope,
                        `${JSON.stringify(line)}: character ${i} ${JSON.stringify(line.charAt(i))} ` +
                        `should be ${run.scope || 'unscoped'}, not ${scopes[i] || 'unscoped'}`);
                }
                offset += run.text.length;
            }
            assert.strictEqual(offset, line.length,
                `${JSON.stringify(line)}: the expectation stops short of the end of the line`);
        }
    });

    it('uses the declared length across the full byte-count range and every address width', function (): void {
        for (const [type, addressBytes] of Object.entries(ADDR_BYTES)) {
            const minimum = addressBytes + 1;
            for (let count = 0; count < minimum; count++) {
                const line = `S${type}0${count}${'00'.repeat(minimum)}`;
                const scopes = scopesOf(line);
                assert.deepStrictEqual(scopes.slice(2, 4), [BADCOUNT, BADCOUNT], line);
                assert.ok(!scopes.includes(CHECKSUM), line);
            }
            for (let count = minimum; count <= 255; count++) {
                const countHex = count.toString(16).padStart(2, '0');
                const address = 'a0'.repeat(addressBytes);
                const data = 'c1'.repeat(count - minimum);
                const prefix = `S${type}${countHex}${address}${data}`;
                const scopes = scopesOf(prefix + 'ffAB');
                assert.ok(scopes.slice(4, 4 + address.length).every((scope) => scope === ADDRESS), prefix);
                assert.ok(scopes.slice(4 + address.length, prefix.length).every((scope) => scope === DATA), prefix);
                assert.deepStrictEqual(scopes.slice(prefix.length), [CHECKSUM, CHECKSUM, '', ''], prefix);
                assert.ok(!scopesOf(prefix).includes(CHECKSUM), prefix);
            }
        }
    });

    it('keeps the count and checksum distinct with the Dark+ and Light+ field selectors', function (): void {
        // Use the relevant rules from the built-in themes so the test needs no VS Code installation.
        for (const [numeric, className] of [['#B5CEA8', '#4EC9B0'], ['#098658', '#267F99']]) {
            registry.setTheme({ settings: [
                { scope: 'constant.numeric', settings: { foreground: numeric } },
                { scope: 'entity.name.class', settings: { foreground: className } }
            ] });
            const { tokens } = grammar.tokenizeLine2('S9030000FC', vsctm.INITIAL);
            const colourMap = registry.getColorMap();
            const colours = new Map<number, string>();
            for (let i = 0; i < tokens.length; i += 2) {
                // The TextMate token metadata stores the foreground colour index in bits 15–23.
                colours.set(tokens[i], colourMap[(tokens[i + 1] >>> 15) & 0x1ff]);
            }
            assert.strictEqual(colours.get(2), numeric);
            assert.strictEqual(colours.get(8), className);
        }
    });
});
