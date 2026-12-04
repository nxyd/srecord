// Manifest checks. Everything VS Code reads before the extension itself runs lives in
// package.json, and a wrong value there cannot be caught by a test running inside the
// extension: the extension is simply started disabled, or not started at all, which no
// in-host assertion can observe. These checks pin the fields that decide it.
import * as assert from 'assert';
import * as fs from 'fs';
import * as path from 'path';

// Compiled to out/src/test/manifest.test.js, three levels down from the repository root
const ROOT = path.resolve(__dirname, '..', '..', '..');
const MANIFEST_PATH = path.join(ROOT, 'package.json');

function readManifest(): any {
    return JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf8'));
}

function resolveContributedPath(value: string): string {
    return path.join(ROOT, value.replace(/^\.\//, ''));
}

// indexOf instead of includes: the project compiles against the es6 library
function contains(list: readonly string[], value: string): boolean {
    return list.indexOf(value) >= 0;
}

describe('extension manifest', function (): void {

    it('parses as strict JSON', function (): void {
        // A trailing comma or a missing brace makes every contribution invisible: VS
        // Code skips the extension without a word about it.
        assert.doesNotThrow(() => JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf8')),
            'package.json must be valid JSON');
    });

    it('declares the repository, the issue tracker and the home page', function (): void {
        const manifest = readManifest();
        assert.strictEqual(manifest.repository.type, 'git');
        assert.ok(/^https:\/\/github\.com\//.test(manifest.repository.url),
            `repository.url should be an https git url, got ${manifest.repository.url}`);
        assert.ok(/^https:\/\//.test(manifest.bugs.url), 'bugs.url should be an https url');
        assert.ok(/^https:\/\//.test(manifest.homepage), 'homepage should be an https url');
        assert.ok(typeof manifest.license === 'string' && manifest.license.length > 0,
            'a license is required to publish');
    });

    it('says the extension works in Restricted Mode', function (): void {
        // VS Code treats an extension that does not answer this question as unable to run
        // in an untrusted workspace and disables it: in the shipped code of 1.149, the
        // fallback of getExtensionUntrustedWorkspaceSupportType() is false. An extension
        // disabled in Restricted Mode has no markers, no status bar and no commands.
        const capabilities = readManifest().capabilities;
        assert.ok(capabilities, 'capabilities must be declared explicitly');
        assert.ok(capabilities.untrustedWorkspaces, 'untrustedWorkspaces must be declared');
        const supported = capabilities.untrustedWorkspaces.supported;
        assert.ok(supported === 'limited' || supported === true,
            'the extension only reads the file that is open, so it has no reason to be ' +
            `disabled in Restricted Mode, got ${supported}`);
        assert.ok(typeof capabilities.untrustedWorkspaces.description === 'string' &&
            capabilities.untrustedWorkspaces.description.length > 0,
            'the description is what VS Code shows about the limitation');
    });

    it('restricts only settings it contributes itself', function (): void {
        // A workspace value must not be able to make the extension rewrite files on save
        // before the folder is trusted. Restricting a key the extension does not
        // contribute would silently restrict somebody else's setting instead.
        const manifest = readManifest();
        const restricted: string[] =
            manifest.capabilities.untrustedWorkspaces.restrictedConfigurations;
        assert.ok(Array.isArray(restricted) && restricted.length > 0,
            'the automatic rewrite on save has to wait for trust');
        const contributed = Object.keys(manifest.contributes.configuration.properties);
        for (const key of restricted) {
            assert.ok(contains(contributed, key), `${key} is restricted but not contributed`);
        }
    });

    it('activates for the language and for both commands', function (): void {
        const manifest = readManifest();
        const events: string[] = manifest.activationEvents;
        assert.ok(contains(events, 'onLanguage:s19'), 'opening an S-record file must activate it');
        const commands: string[] = manifest.contributes.commands.map((c: any) => c.command);
        assert.deepStrictEqual(commands, ['SRecord.Find', 'SRecord.Repair']);
        for (const command of commands) {
            assert.ok(contains(events, `onCommand:${command}`),
                `the declared minimum engine needs an activation event for ${command}`);
        }
    });

    it('points every contributed file at something that exists', function (): void {
        const manifest = readManifest();
        assert.ok(fs.existsSync(resolveContributedPath(`${manifest.main}.js`)),
            'main must point at compiled code');
        for (const grammar of manifest.contributes.grammars) {
            assert.ok(fs.existsSync(resolveContributedPath(grammar.path)),
                `the grammar ${grammar.path} must exist`);
        }
        // A language may point at a configuration file, and the shipped manifest of
        // 0.1.0 did: ./language-configuration.json, a file that has never existed in
        // this repository (git cat-file -e HEAD:language-configuration.json answers that
        // the path is not in HEAD), so VS Code reported the contribution and used
        // nothing. The reference is gone; a later one is only accepted if the file is
        // really there.
        for (const language of manifest.contributes.languages) {
            if (typeof language.configuration === 'string') {
                assert.ok(fs.existsSync(resolveContributedPath(language.configuration)),
                    `the language configuration ${language.configuration} must exist`);
            }
        }

        assert.ok(fs.existsSync(resolveContributedPath(manifest.icon)), 'the icon must exist');
    });

    it('claims the S-record extensions and no others', function (): void {
        const manifest = readManifest();
        const extensions: string[] = manifest.contributes.languages[0].extensions;
        for (const owned of ['.s19', '.s28', '.s37', '.s33', '.s21', '.sx', '.srec', '.mot']) {
            assert.ok(contains(extensions, owned), `${owned} is an S-record file name`);
        }
        // Intel HEX is a different format with a different extension; claiming .hex would
        // take files away from the extension that handles them.
        assert.ok(!contains(extensions, '.hex'), '.hex belongs to Intel HEX, not S-records');
    });
});
