import * as assert from 'assert';
import * as fs from 'fs';
import * as path from 'path';

// Compiled to out/src/test/grammar.test.js.
const ROOT = path.resolve(__dirname, '..', '..', '..');

describe('srecord grammar', function (): void {
    it('contributes a valid JSON grammar with the declared root scope', function (): void {
        const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
        const contribution = manifest.contributes.grammars[0];
        const source = fs.readFileSync(path.resolve(ROOT, contribution.path), 'utf8');
        const grammar = JSON.parse(source);

        assert.strictEqual(contribution.scopeName, 'text.s19');
        assert.strictEqual(grammar.scopeName, contribution.scopeName);
    });
});
