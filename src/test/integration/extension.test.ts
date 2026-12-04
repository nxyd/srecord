// Integration test cases that run inside a real VS Code instance: they cover runtime
// behaviour a mock cannot reach — real activation, the real command-palette path, real
// WorkspaceEdit persistence, the real save pipeline and real diagnostics.
import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';
import { SRecordLine } from '../../srecLine';
import { SRecordDocument } from '../../srecDoc';

const EXTENSION_ID = 'xiaoyongdong.srecord';

// Fixtures verified against the parser (see the measured output of out/src/srecLine.js)
const BROKEN = 'S10D00002547CD2800010203040587';
const BROKEN_REPAIRED = 'S10D00002547CD2800010203040582';
const LEGAL_S5 = 'S50500000001F9';
const LEGAL_S0 = 'S007000043445233EC';
const LEGAL_S9 = 'S9030000FC';
const INVALID = 'JUNKLINE';

// A legal S1 record with four data bytes at a sequential address, used to build files
// big enough for a full re-parse to be measurable.
function legalS1(index: number): string {
    const addr = (index * 4) & 0xFFFF;
    const bytes = [0x07, (addr >> 8) & 0xFF, addr & 0xFF, 0x01, 0x02, 0x03, 0x04];
    let sum = 0;
    for (const byte of bytes) { sum += byte; }
    const hex = (byte: number) => ('0' + (byte & 0xFF).toString(16).toUpperCase()).slice(-2);
    return 'S1' + bytes.map(hex).join('') + hex((~sum) & 0xFF);
}

let tmpDir: string;

function writeTmpFile(name: string, lines: string[]): string {
    const full = path.join(tmpDir, name);
    fs.writeFileSync(full, lines.join('\n'), 'ascii');
    return full;
}

function readLines(full: string): string[] {
    return fs.readFileSync(full, 'utf8').split('\n');
}

async function waitUntil(predicate: () => boolean, timeoutMs: number, what: string): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
        if (predicate()) {
            return;
        }
        await new Promise<void>((resolve) => setTimeout(resolve, 50));
    }
    assert.ok(false, `Timed out waiting for: ${what}`);
}

async function closeAllEditors(): Promise<void> {
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    await waitUntil(() => vscode.window.activeTextEditor === undefined, 5000, 'all editors are closed');
}
// Apply a change through the real editor: the user edit path is TextEditor.edit,
// TextDocument has no edit method.
async function appendNewlineThroughEditor(doc: vscode.TextDocument): Promise<boolean> {
    const editor = vscode.window.activeTextEditor;
    if (!editor || editor.document !== doc) {
        return false;
    }
    const last = doc.lineCount - 1;
    return editor.edit((builder) => {
        builder.insert(new vscode.Position(last, doc.lineAt(last).text.length), '\n');
    });
}


suite('srecord integration tests (real VS Code instance)', function (): void {

    suiteSetup(function (): void {
        tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'srecord-it-'));
    });

    suiteTeardown(function (): void {
        try {
            fs.rmSync(tmpDir, { recursive: true, force: true });
        } catch {
            // Failing to clean up the temp directory does not affect the test result
        }
    });

    test('running a command with no editor open: shows a message instead of throwing', async function (): Promise<void> {
        await closeAllEditors();

        // The old code threw TypeError: Cannot read properties of undefined (reading 'document') here
        await vscode.commands.executeCommand('SRecord.Repair');
        // With no editor, Find returns before the input box opens, so it cannot hang
        await vscode.commands.executeCommand('SRecord.Find');
    });

    test('opening a .s19 file: activates onLanguage and the language mode is s19', async function (): Promise<void> {
        const file = writeTmpFile('activate.s19', [LEGAL_S0, LEGAL_S9]);
        const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(file));
        assert.strictEqual(doc.languageId, 's19', 'the file extension should map to the s19 language');

        const ext = vscode.extensions.getExtension(EXTENSION_ID);
        assert.ok(ext, `extension ${EXTENSION_ID} not found`);
        await ext!.activate();
        assert.strictEqual(ext!.isActive, true, 'the extension should be active');
    });

    test('Repair command: rewrites only genuinely broken lines, every other record is byte-identical', async function (): Promise<void> {
        const file = writeTmpFile('repair.s19', [LEGAL_S0, BROKEN, LEGAL_S5, LEGAL_S9]);
        const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(file));
        await vscode.window.showTextDocument(doc);
        await waitUntil(() => vscode.window.activeTextEditor !== undefined, 5000, 'the editor is active');

        await vscode.commands.executeCommand('SRecord.Repair');
        await waitUntil(() => doc.lineAt(1).text === BROKEN_REPAIRED, 5000, 'the broken line is repaired');

        assert.deepStrictEqual(doc.getText().split('\n'),
            [LEGAL_S0, BROKEN_REPAIRED, LEGAL_S5, LEGAL_S9],
            'repair should only change line 2; the S5 count record must stay untouched');
    });

    test('Repair on an all-legal file: content is completely unchanged', async function (): Promise<void> {
        const file = writeTmpFile('clean.s19', [LEGAL_S0, LEGAL_S5, LEGAL_S9]);
        const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(file));
        await vscode.window.showTextDocument(doc);
        await waitUntil(() => vscode.window.activeTextEditor !== undefined, 5000, 'the editor is active');

        await vscode.commands.executeCommand('SRecord.Repair');
        await new Promise<void>((resolve) => setTimeout(resolve, 300));

        assert.strictEqual(doc.getText(), [LEGAL_S0, LEGAL_S5, LEGAL_S9].join('\n'));
        assert.strictEqual(doc.isDirty, false, 'with no changes the document must not be marked dirty');
    });

    test('invalid line: reported as a diagnostic in the Problems panel, not an error popup', async function (): Promise<void> {
        const file = writeTmpFile('invalid.s19', [LEGAL_S0, INVALID, LEGAL_S9]);
        const uri = vscode.Uri.file(file);
        const doc = await vscode.workspace.openTextDocument(uri);
        await vscode.window.showTextDocument(doc);

        await waitUntil(() => vscode.languages.getDiagnostics(uri).length > 0, 5000, 'the invalid line produces a diagnostic');

        const diags = vscode.languages.getDiagnostics(uri);
        assert.strictEqual(diags.length, 1, 'only one line is invalid, so there should be exactly 1 diagnostic');
        assert.strictEqual(diags[0].range.start.line, 1, 'the diagnostic should land on the JUNKLINE row');
        assert.strictEqual(diags[0].severity, vscode.DiagnosticSeverity.Error);

        // An invalid line is never rewritten automatically
        assert.strictEqual(doc.lineAt(1).text, INVALID);
    });

    test('a lowercase file: only the genuinely invalid line is reported', async function (): Promise<void> {
        const file = writeTmpFile('lower.s19',
            [LEGAL_S0.toLowerCase(), INVALID, LEGAL_S9.toLowerCase()]);
        const uri = vscode.Uri.file(file);
        const doc = await vscode.workspace.openTextDocument(uri);
        await vscode.window.showTextDocument(doc);

        // Waiting for exactly one diagnostic proves the parse really ran: the two
        // lowercase records must contribute nothing to the Problems panel.
        await waitUntil(() => vscode.languages.getDiagnostics(uri).length === 1, 5000,
            'the JUNK line is the only diagnostic of a lowercase file');
        assert.strictEqual(vscode.languages.getDiagnostics(uri)[0].range.start.line, 1,
            'the single diagnostic must be the JUNK line, not a lowercase record');
        assert.strictEqual(doc.lineAt(0).text, LEGAL_S0.toLowerCase());
    });

    test('repairOnSave=true: a real save fixes the file and repairs it only once', async function (): Promise<void> {
        const cfg = vscode.workspace.getConfiguration('srecord');
        await cfg.update('repairOnSave', true, vscode.ConfigurationTarget.Global);
        try {
            const file = writeTmpFile('save.s19', [BROKEN, LEGAL_S5]);
            const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(file));
            await vscode.window.showTextDocument(doc);
            await waitUntil(() => vscode.window.activeTextEditor !== undefined, 5000, 'the editor is active');

            // Create a real user edit so the save event carries this document
            const edited = await appendNewlineThroughEditor(doc);
            assert.ok(edited, 'failed to create a user edit');

            await doc.save();

            await waitUntil(() => readLines(file)[0] === BROKEN_REPAIRED, 5000, 'the on-disk content is repaired after saving');

            const onDisk = readLines(file);
            assert.strictEqual(onDisk[0], BROKEN_REPAIRED);
            assert.strictEqual(onDisk[1], LEGAL_S5, 'legal records must not be modified');
            assert.strictEqual(doc.isDirty, false, 'after writing the repair back the document should be saved');

            // The save pipeline must converge: no further rewrites of the file
            const snapshot = fs.readFileSync(file, 'utf8');
            await new Promise<void>((resolve) => setTimeout(resolve, 500));
            assert.strictEqual(fs.readFileSync(file, 'utf8'), snapshot, 'no repeated writes should keep happening after the save');
        } finally {
            await cfg.update('repairOnSave', undefined, vscode.ConfigurationTarget.Global);
        }
    });

    test('repairOnSave=false (default): saving leaves the file untouched', async function (): Promise<void> {
        const file = writeTmpFile('nosave.s19', [BROKEN, LEGAL_S5]);
        const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(file));
        await vscode.window.showTextDocument(doc);
        await waitUntil(() => vscode.window.activeTextEditor !== undefined, 5000, 'the editor is active');

        const edited = await appendNewlineThroughEditor(doc);
        assert.ok(edited, 'failed to create a user edit');

        await doc.save();
        await new Promise<void>((resolve) => setTimeout(resolve, 500));

        assert.strictEqual(fs.readFileSync(file, 'utf8'), [BROKEN, LEGAL_S5, ''].join('\n'),
            'saving must not repair the file while the setting is off');
    });

    test('every registered extension opens with the s19 language mode', async function (): Promise<void> {
        for (const extension of ['.mot', '.s33', '.s21', '.srec', '.s28', '.s37', '.sx']) {
            const file = writeTmpFile('registered' + extension, [LEGAL_S9]);
            const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(file));
            assert.strictEqual(doc.languageId, 's19', `${extension} should open as an S-record file`);
        }
    });

    test('content change far from the cursor: the new invalid line is flagged without a cursor move', async function (): Promise<void> {
        const file = writeTmpFile('live-add.s19', [LEGAL_S0, LEGAL_S9]);
        const uri = vscode.Uri.file(file);
        const doc = await vscode.workspace.openTextDocument(uri);
        const editor = await vscode.window.showTextDocument(doc);
        await waitUntil(() => vscode.window.activeTextEditor !== undefined, 5000, 'the editor is active');

        // Park the cursor at the top so that an edit at the end of the file cannot move
        // it. A real VS Code instance then sends no selection event at all (measured:
        // 0 selection events, 2 document events), so only a document change listener
        // can refresh what the extension reports.
        editor.selection = new vscode.Selection(0, 0, 0, 0);
        await waitUntil(() => vscode.languages.getDiagnostics(uri).length === 0, 5000, 'the clean file has no diagnostic');

        const last = doc.lineCount - 1;
        const workspaceEdit = new vscode.WorkspaceEdit();
        workspaceEdit.insert(uri, new vscode.Position(last, doc.lineAt(last).text.length), `\n${INVALID}`);
        assert.ok(await vscode.workspace.applyEdit(workspaceEdit), 'the edit should apply');

        await waitUntil(() => vscode.languages.getDiagnostics(uri).length === 1, 5000,
            'the invalid line added far from the cursor is flagged on its own');
        assert.strictEqual(doc.lineAt(2).text, INVALID);
        assert.strictEqual(vscode.languages.getDiagnostics(uri)[0].range.start.line, 2,
            'the diagnostic must land on the line that was just added');
    });

    test('deleting an invalid line far from the cursor: its diagnostic disappears', async function (): Promise<void> {
        const file = writeTmpFile('live-remove.s19', [LEGAL_S0, INVALID, LEGAL_S9]);
        const uri = vscode.Uri.file(file);
        const doc = await vscode.workspace.openTextDocument(uri);
        const editor = await vscode.window.showTextDocument(doc);
        await waitUntil(() => vscode.window.activeTextEditor !== undefined, 5000, 'the editor is active');

        editor.selection = new vscode.Selection(0, 0, 0, 0);
        await waitUntil(() => vscode.languages.getDiagnostics(uri).length === 1, 5000, 'the invalid line is flagged');

        const workspaceEdit = new vscode.WorkspaceEdit();
        workspaceEdit.delete(uri, doc.lineAt(1).rangeIncludingLineBreak);
        assert.ok(await vscode.workspace.applyEdit(workspaceEdit), 'the delete should apply');

        // Without a document change listener the squiggle stayed on line 2 forever,
        // reporting an error on a record that is valid again.
        await waitUntil(() => vscode.languages.getDiagnostics(uri).length === 0, 5000,
            'the squiggle must not stay on a line that is now a valid record');
        assert.deepStrictEqual(doc.getText().split('\n'), [LEGAL_S0, LEGAL_S9]);
    });

    test('inserting a record above an invalid line moves its diagnostic down', async function (): Promise<void> {
        const file = writeTmpFile('shift-down.s19', [LEGAL_S0, INVALID, LEGAL_S9]);
        const uri = vscode.Uri.file(file);
        const doc = await vscode.workspace.openTextDocument(uri);
        await vscode.window.showTextDocument(doc);
        await waitUntil(() => vscode.languages.getDiagnostics(uri).length === 1, 5000, 'the invalid line is flagged');
        assert.strictEqual(vscode.languages.getDiagnostics(uri)[0].range.start.line, 1);

        const workspaceEdit = new vscode.WorkspaceEdit();
        workspaceEdit.insert(uri, new vscode.Position(0, 0), LEGAL_S5 + '\n');
        assert.ok(await vscode.workspace.applyEdit(workspaceEdit), 'the insert should apply');

        // A diagnostic carries its line number, so a change of the line count above it
        // has to move it: vscode.Position is read only, nothing can be shifted in place.
        await waitUntil(() => vscode.languages.getDiagnostics(uri).length === 1 &&
            vscode.languages.getDiagnostics(uri)[0].range.start.line === 2, 5000,
            'the diagnostic follows its record down to the third line');
        assert.strictEqual(doc.lineAt(2).text, INVALID);
    });

    test('deleting a record above an invalid line moves its diagnostic up', async function (): Promise<void> {
        const file = writeTmpFile('shift-up.s19', [LEGAL_S0, LEGAL_S5, INVALID, LEGAL_S9]);
        const uri = vscode.Uri.file(file);
        const doc = await vscode.workspace.openTextDocument(uri);
        await vscode.window.showTextDocument(doc);
        await waitUntil(() => vscode.languages.getDiagnostics(uri).length === 1, 5000, 'the invalid line is flagged');

        const workspaceEdit = new vscode.WorkspaceEdit();
        workspaceEdit.delete(uri, doc.lineAt(0).rangeIncludingLineBreak);
        assert.ok(await vscode.workspace.applyEdit(workspaceEdit), 'the delete should apply');

        await waitUntil(() => vscode.languages.getDiagnostics(uri).length === 1 &&
            vscode.languages.getDiagnostics(uri)[0].range.start.line === 1, 5000,
            'the diagnostic moves up with its record');
        assert.strictEqual(doc.lineAt(1).text, INVALID);
    });

    test('undo of an invalid line: the diagnostic disappears with it', async function (): Promise<void> {
        const file = writeTmpFile('undo.s19', [LEGAL_S0, LEGAL_S9]);
        const uri = vscode.Uri.file(file);
        const doc = await vscode.workspace.openTextDocument(uri);
        const editor = await vscode.window.showTextDocument(doc);
        await waitUntil(() => vscode.window.activeTextEditor !== undefined, 5000, 'the editor is active');
        await waitUntil(() => vscode.languages.getDiagnostics(uri).length === 0, 5000, 'the clean file has no diagnostic');

        assert.ok(await editor.edit((builder) => {
            builder.insert(new vscode.Position(1, LEGAL_S9.length), '\n' + INVALID);
        }), 'the edit should apply');
        await waitUntil(() => vscode.languages.getDiagnostics(uri).length === 1, 5000, 'the added line is flagged');

        await vscode.commands.executeCommand('undo');

        // Undo arrives as an ordinary content change with its own version; keeping the
        // cache in step is what clears the squiggle here.
        await waitUntil(() => vscode.languages.getDiagnostics(uri).length === 0, 5000,
            'the undone line must not stay flagged');
        assert.deepStrictEqual(doc.getText().split('\n'), [LEGAL_S0, LEGAL_S9]);
    });

    test('typing one character re-parses the edited line instead of the whole file', async function (): Promise<void> {
        const N = 20000;
        const lines: string[] = [];
        for (let i = 0; i < N; i++) { lines.push(legalS1(i)); }
        const file = writeTmpFile('incremental.s19', lines);
        const uri = vscode.Uri.file(file);
        const doc = await vscode.workspace.openTextDocument(uri);
        const editor = await vscode.window.showTextDocument(doc);
        await waitUntil(() => vscode.window.activeTextEditor !== undefined, 5000, 'the editor is active');

        // SRecordLine.size() is called once per parsed line, so counting the calls shows
        // how many lines a keystroke really re-parses. Without the incremental cache the
        // number below is N: a measured 82 ms of extension host per keystroke at 100000
        // lines, which is what made editing a large image stutter.
        let parsed = 0;
        const originalSize = SRecordLine.prototype.size;
        SRecordLine.prototype.size = function (this: SRecordLine): number {
            parsed++;
            return originalSize.call(this);
        };
        try {
            // Let the parse of the freshly opened file finish before counting
            await waitUntil(() => vscode.languages.getDiagnostics(uri).length === 0, 5000, 'the file is read as legal');
            await new Promise<void>((resolve) => setTimeout(resolve, 500));
            parsed = 0;

            assert.ok(await editor.edit((builder) => {
                builder.replace(new vscode.Range(10000, 6, 10000, 8), 'ZZ');
            }), 'the edit should apply');

            await waitUntil(() => vscode.languages.getDiagnostics(uri).length === 1, 5000,
                'the edited line is reported invalid');
            await new Promise<void>((resolve) => setTimeout(resolve, 200));
        } finally {
            SRecordLine.prototype.size = originalSize;
        }

        assert.strictEqual(doc.lineAt(10000).text.length, lines[10000].length,
            'two characters were replaced by two, so the line keeps its length');
        assert.ok(parsed < 100,
            `one keystroke must re-parse one line, but ${parsed} lines of ${N} were parsed`);
        assert.strictEqual(vscode.languages.getDiagnostics(uri)[0].range.start.line, 10000,
            'the diagnostic must sit on the line that was edited');
    });

    test('a line break typed into a CRLF file re-parses the lines it produced, not the file', async function (): Promise<void> {
        const N = 20000;
        const lines: string[] = [LEGAL_S0];
        for (let i = 0; i < N; i++) { lines.push(legalS1(i)); }
        lines.push(LEGAL_S9);

        // A document whose stored line ending is CRLF reports one inserted line break as
        // "\r\n" - measured in a real instance: eol=CRLF, and the change text of a single
        // Enter was "\r\n". The cache has to take that pair as the one line break it is;
        // refusing it re-parsed all 20002 lines for one keystroke.
        const file = path.join(tmpDir, 'crlf-incremental.s19');
        fs.writeFileSync(file, lines.join('\r\n'), 'ascii');
        const uri = vscode.Uri.file(file);
        const doc = await vscode.workspace.openTextDocument(uri);
        const editor = await vscode.window.showTextDocument(doc);
        assert.strictEqual(doc.eol, vscode.EndOfLine.CRLF, 'the fixture must keep its CRLF endings');
        await waitUntil(() => vscode.window.activeTextEditor !== undefined, 5000, 'the editor is active');
        await waitUntil(() => vscode.languages.getDiagnostics(uri).length === 0, 5000, 'the file is read as legal');
        await new Promise<void>((resolve) => setTimeout(resolve, 500));

        let parsed = 0;
        const originalSize = SRecordLine.prototype.size;
        SRecordLine.prototype.size = function (this: SRecordLine): number {
            parsed++;
            return originalSize.call(this);
        };
        try {
            parsed = 0;
            assert.ok(await editor.edit((builder) => {
                builder.insert(new vscode.Position(0, doc.lineAt(0).text.length), '\n');
            }), 'the line break should apply');
            await waitUntil(() => doc.lineCount === lines.length + 1, 5000, 'the line break lands');
            await new Promise<void>((resolve) => setTimeout(resolve, 500));
        } finally {
            SRecordLine.prototype.size = originalSize;
        }

        assert.ok(parsed < 100,
            `one line break must not re-parse the file, but ${parsed} of ${lines.length} lines were parsed`);
        // The empty line the break left behind is reported, and the records below it moved
        // down unchanged.
        await waitUntil(() => vscode.languages.getDiagnostics(uri).length === 1, 5000,
            'the empty line the break left behind is reported');
        assert.strictEqual(vscode.languages.getDiagnostics(uri)[0].range.start.line, 1,
            'the report belongs to the line the break opened');
        assert.strictEqual(doc.lineAt(2).text, legalS1(0), 'the record below moved down unchanged');
    });

    test('a file opened without an editor still gets its markers', async function (): Promise<void> {
        // openTextDocument on its own creates the document without an editor, so no active
        // editor event and no selection event ever fires for it: without the open listener
        // the file would carry no markers until someone clicked on it.
        const file = writeTmpFile('opened-in-background.s19', [LEGAL_S0, INVALID, LEGAL_S9]);
        const uri = vscode.Uri.file(file);
        await vscode.workspace.openTextDocument(uri);

        // The batch that satisfies the wait is kept, so the assertion below is about the
        // diagnostics that were there when the condition held, not about a later batch.
        let found: vscode.Diagnostic[] = [];
        await waitUntil(() => {
            found = vscode.languages.getDiagnostics(uri);
            return found.length === 1;
        }, 5000, 'a file opened without an editor is reported anyway');
        assert.strictEqual(found[0].range.start.line, 1, 'the report belongs to the line that is wrong');
    });

    test('a document left in the background: an error that is gone disappears from it', async function (): Promise<void> {
        const fileA = writeTmpFile('bg-a.s19', [LEGAL_S0, INVALID, LEGAL_S9]);
        const fileB = writeTmpFile('bg-b.s19', [LEGAL_S0, LEGAL_S9]);
        const uriA = vscode.Uri.file(fileA);
        const uriB = vscode.Uri.file(fileB);

        const docA = await vscode.workspace.openTextDocument(uriA);
        await vscode.window.showTextDocument(docA);
        await waitUntil(() => vscode.languages.getDiagnostics(uriA).length === 1, 5000,
            'the invalid line of A is flagged');

        // B takes the focus. A stays open, but it is no longer the document the
        // extension keeps a parse for.
        const docB = await vscode.workspace.openTextDocument(uriB);
        await vscode.window.showTextDocument(docB);
        await waitUntil(() => (vscode.window.activeTextEditor
            ? vscode.window.activeTextEditor.document.uri.toString() === uriB.toString()
            : false), 5000, 'B has the focus');

        const workspaceEdit = new vscode.WorkspaceEdit();
        workspaceEdit.delete(uriA, docA.lineAt(1).rangeIncludingLineBreak);
        assert.ok(await vscode.workspace.applyEdit(workspaceEdit), 'the delete should apply');

        // Measured before the fix: A kept its error marker even though both records left
        // in it are valid, and the marker only went away when A was shown again.
        await waitUntil(() => vscode.languages.getDiagnostics(uriA).length === 0, 5000,
            'A must not keep an error for a line it no longer contains');
        assert.strictEqual(docA.lineCount, 2, 'A holds its two valid records and nothing else');
    });

    test('a document left in the background: a new invalid line is flagged while it is hidden', async function (): Promise<void> {
        const fileA = writeTmpFile('bg2-a.s19', [LEGAL_S0, LEGAL_S9]);
        const fileB = writeTmpFile('bg2-b.s19', [LEGAL_S0, LEGAL_S9]);
        const uriA = vscode.Uri.file(fileA);
        const uriB = vscode.Uri.file(fileB);

        const docA = await vscode.workspace.openTextDocument(uriA);
        await vscode.window.showTextDocument(docA);
        await waitUntil(() => vscode.languages.getDiagnostics(uriA).length === 0, 5000,
            'A starts clean');

        const docB = await vscode.workspace.openTextDocument(uriB);
        await vscode.window.showTextDocument(docB);
        await waitUntil(() => (vscode.window.activeTextEditor
            ? vscode.window.activeTextEditor.document.uri.toString() === uriB.toString()
            : false), 5000, 'B has the focus');

        const last = docA.lineCount - 1;
        const workspaceEdit = new vscode.WorkspaceEdit();
        workspaceEdit.insert(uriA, new vscode.Position(last, docA.lineAt(last).text.length),
            `\n${INVALID}`);
        assert.ok(await vscode.workspace.applyEdit(workspaceEdit), 'the insert should apply');

        // A file the Problems panel reports as clean while it carries an unreadable line
        // is as wrong as a file reported as broken while it is clean.
        await waitUntil(() => vscode.languages.getDiagnostics(uriA).length === 1, 5000,
            'the line added to the hidden document A is flagged');
        assert.strictEqual(docA.lineAt(last + 1).text, INVALID,
            'the line added to A is its last line');
        assert.strictEqual(vscode.languages.getDiagnostics(uriA)[0].range.start.line, last + 1,
            'the marker belongs to the line that was added to A');
        assert.strictEqual(vscode.languages.getDiagnostics(uriB).length, 0,
            'B, which has the focus, must not inherit the problems of A');
    });

    test('the real file from issue #8: CRLF records and no final line break parse clean, and a real error in it is still caught', async function (): Promise<void> {
        // A user supplied file, kept as a fixture: 32 data byte S3 records, CRLF line
        // endings and no line break after the last record. Written by a real tool chain,
        // so it is the least artificial input the extension has.
        const fixture = path.resolve(__dirname, '..', '..', '..', '..', 'tests', 'test_#8.s19');
        assert.ok(fs.existsSync(fixture), `the fixture ${fixture} should exist`);

        // The fixture is copied before anything is done to it, and the check is turned
        // around: waiting for a diagnostic count of zero proves nothing on its own,
        // because the count is zero before the extension has reported anything at all.
        // The file therefore has to be seen carrying an error first, and seen clean
        // again once that error is undone.
        const copy = path.join(tmpDir, 'issue8.s19');
        fs.writeFileSync(copy, fs.readFileSync(fixture));
        const uri = vscode.Uri.file(copy);
        const doc = await vscode.workspace.openTextDocument(uri);
        assert.strictEqual(doc.languageId, 's19', 'the .s19 file must open as an S-record');
        const editor = await vscode.window.showTextDocument(doc);
        assert.strictEqual(doc.lineCount, 2, 'the fixture holds two records');
        assert.ok(doc.lineAt(0).text.startsWith('S325'), 'the first record is a 32 byte S3 record');

        const last = doc.lineCount - 1;
        assert.ok(await editor.edit((builder) => {
            builder.insert(new vscode.Position(last, doc.lineAt(last).text.length), '\nJUNKLINE');
        }), 'the edit should apply');
        await waitUntil(() => vscode.languages.getDiagnostics(uri).length === 1, 5000,
            'an invalid line added to the CRLF file is reported');

        await vscode.commands.executeCommand('undo');
        await waitUntil(() => vscode.languages.getDiagnostics(uri).length === 0, 5000,
            'with that line gone, the CRLF endings and the missing final break are clean');
    });

    test('markers are kept per invalid line, not per line of the file', async function (): Promise<void> {
        const N = 3000;
        const lines: string[] = [];
        for (let i = 0; i < N; i++) { lines.push(legalS1(i)); }
        const invalidLine = N >> 1;
        lines[invalidLine] = INVALID;
        const file = writeTmpFile('sparse-markers.s19', lines);
        const uri = vscode.Uri.file(file);
        const doc = await vscode.workspace.openTextDocument(uri);
        const editor = await vscode.window.showTextDocument(doc);
        await waitUntil(() => vscode.languages.getDiagnostics(uri).length === 1, 5000,
            'the one invalid line is flagged');
        await new Promise<void>((resolve) => setTimeout(resolve, 300));

        // What the extension holds has to stay proportional to the number of invalid
        // lines. With one diagnostic slot per line of the document, a single newline in
        // a 100000 line file measured 2.13 ms in the extension host even when the file
        // held exactly one invalid record, because that slot array was as long as the
        // file and was rebuilt by every structural change. An array has no size
        // property either, so if that representation comes back this records -1.
        const held: number[] = [];
        const proto = SRecordDocument.prototype as unknown as {
            _rebuildDiagnostics(document: vscode.TextDocument): void;
        };
        const original = proto._rebuildDiagnostics;
        proto._rebuildDiagnostics = function (this: { _diagByLine: unknown },
            document: vscode.TextDocument): void {
            original.call(this, document);
            const entries = this._diagByLine as { size?: number };
            held.push(typeof entries.size === 'number' ? entries.size : -1);
        };

        const EDITS = 10;
        try {
            for (let round = 0; round < EDITS; round++) {
                assert.ok(await editor.edit((builder) => {
                    builder.insert(new vscode.Position(0, 0), '\n');
                }), `structural edit ${round} should apply`);
                const expected = invalidLine + round + 1;
                await waitUntil(() => {
                    const diags = vscode.languages.getDiagnostics(uri);
                    return diags.length === 1 && diags[0].range.start.line === expected;
                }, 5000, `the marker moved down to line ${expected}`);
            }
            await new Promise<void>((resolve) => setTimeout(resolve, 200));
        } finally {
            proto._rebuildDiagnostics = original;
        }

        assert.ok(held.length > 0, 'a structural change must rebuild the markers');
        const most = Math.max.apply(Math, held);
        assert.ok(most >= 0 && most <= 2,
            `one entry per invalid line is expected, and a negative sample means one slot ` +
            `per line came back: ${most} entries were held for ${doc.lineCount} lines`);
        assert.strictEqual(vscode.languages.getDiagnostics(uri)[0].range.start.line,
            invalidLine + EDITS, 'the marker must still sit on the invalid line');
    });

    test('an invalid line that changes length keeps a squiggle over all of it', async function (): Promise<void> {
        const file = writeTmpFile('resize.s19', [LEGAL_S0, 'JUNKLINE', LEGAL_S9]);
        const uri = vscode.Uri.file(file);
        const doc = await vscode.workspace.openTextDocument(uri);
        const editor = await vscode.window.showTextDocument(doc);
        await waitUntil(() => vscode.languages.getDiagnostics(uri).length === 1, 5000,
            'the invalid line is flagged');
        assert.strictEqual(vscode.languages.getDiagnostics(uri)[0].range.end.character,
            'JUNKLINE'.length, 'the squiggle covers the whole line to begin with');

        // The line keeps its number and grows. Its marker has to be replaced rather
        // than carried over, because a Diagnostic range cannot be modified in place.
        assert.ok(await editor.edit((builder) => {
            builder.insert(new vscode.Position(1, 'JUNKLINE'.length), 'XX');
        }), 'the edit should apply');
        await waitUntil(() => {
            const diags = vscode.languages.getDiagnostics(uri);
            return diags.length === 1 && diags[0].range.end.character === 'JUNKLINEXX'.length;
        }, 5000, 'the squiggle covers the longer line');

        // And it has to shrink the same way, or a shorter line keeps a squiggle past EOL.
        assert.ok(await editor.edit((builder) => {
            builder.delete(new vscode.Range(1, 'JUNKLINEXX'.length - 2, 1, 'JUNKLINEXX'.length));
        }), 'the delete should apply');
        await waitUntil(() => {
            const diags = vscode.languages.getDiagnostics(uri);
            return diags.length === 1 && diags[0].range.end.character === 'JUNKLINE'.length;
        }, 5000, 'the squiggle shrinks back with the line');
        assert.strictEqual(doc.lineAt(1).text, 'JUNKLINE', 'the line is still no record');
    });

    test('an invalid line sliding into another invalid line does not inherit its squiggle', async function (): Promise<void> {
        // Two invalid lines of different lengths, one above the other. Deleting the top
        // one moves the longer line into its place, so the rebuild finds a marker already
        // stored for that line number: the one that is kept has to describe the line that
        // is there now, not the line that used to be there.
        const file = writeTmpFile('inherit.s19', ['SHORT', 'JUNKLINE', LEGAL_S9]);
        const uri = vscode.Uri.file(file);
        const doc = await vscode.workspace.openTextDocument(uri);
        await vscode.window.showTextDocument(doc);
        await waitUntil(() => vscode.languages.getDiagnostics(uri).length === 2, 5000,
            'both non records are flagged');

        const workspaceEdit = new vscode.WorkspaceEdit();
        workspaceEdit.delete(uri, doc.lineAt(0).rangeIncludingLineBreak);
        assert.ok(await vscode.workspace.applyEdit(workspaceEdit), 'the delete should apply');

        await waitUntil(() => {
            const diags = vscode.languages.getDiagnostics(uri);
            return diags.length === 1 && diags[0].range.start.line === 0 &&
                diags[0].range.end.character === 'JUNKLINE'.length;
        }, 5000, 'the squiggle covers the whole of the line that moved up');
        assert.strictEqual(doc.lineAt(0).text, 'JUNKLINE', 'the longer line is now the first line');
    });

    test('an edit that arrives as several changes at once: no marker survives on a clean file', async function (): Promise<void> {
        // A single content change event carrying more than one change cannot be applied
        // incrementally, so it takes the full parse path: multi cursor typing, replace
        // all, a WorkspaceEdit with several edits, and the undo of any of those. A full
        // parse has to republish what it just built. It used to compare against a map it
        // had emptied one line earlier, so a file left with no invalid record looked
        // unchanged and the squiggles of the records that had just become valid stayed.
        const file = writeTmpFile('multi-change.s19', ['JUNKLINE', LEGAL_S0, 'JUNKLINE2', LEGAL_S9]);
        const uri = vscode.Uri.file(file);
        const doc = await vscode.workspace.openTextDocument(uri);
        await vscode.window.showTextDocument(doc);
        await waitUntil(() => vscode.languages.getDiagnostics(uri).length === 2, 5000,
            'both invalid lines are flagged');

        // Guards that this really is the path under test. Without more than one change in
        // the event the incremental code would answer instead and prove nothing.
        let fullParses = 0;
        const proto = SRecordDocument.prototype as unknown as {
            _fullParse(document: vscode.TextDocument): void;
        };
        const original = proto._fullParse;
        proto._fullParse = function (this: unknown, document: vscode.TextDocument): void {
            fullParses++;
            original.call(this, document);
        };

        try {
            const workspaceEdit = new vscode.WorkspaceEdit();
            // Neither invalid line is last on purpose: deleting the last line of a file
            // with no line break after it empties the line instead of removing it.
            workspaceEdit.delete(uri, doc.lineAt(0).rangeIncludingLineBreak);
            workspaceEdit.delete(uri, doc.lineAt(2).rangeIncludingLineBreak);
            assert.ok(await vscode.workspace.applyEdit(workspaceEdit), 'the delete should apply');

            // The scenario has to be the intended one before anything is read into it:
            // both deletes arrive in one event carrying more than one change, which is
            // what sends the extension to a full parse.
            await new Promise<void>((resolve) => setTimeout(resolve, 300));
            assert.ok(fullParses > 0,
                'the two deletes must arrive as one event with several changes');

            // Waiting for nothing is only a meaningful assertion because two markers were
            // on screen a moment before: that count can only reach 0 if the extension
            // publishes, never because nothing had been reported yet.
            await waitUntil(() => vscode.languages.getDiagnostics(uri).length === 0, 5000,
                'no marker may survive on a file whose records are all valid');
        } finally {
            proto._fullParse = original;
        }

        assert.strictEqual(doc.lineCount, 2, 'the two invalid lines are gone');
        assert.deepStrictEqual(doc.getText().split('\n'), [LEGAL_S0, LEGAL_S9],
            'only the two valid records are left');
    });
});
