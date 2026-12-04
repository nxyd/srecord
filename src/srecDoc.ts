import * as vscode from 'vscode';
import { SRecordLineCache } from './lineCache';
import { formatSize } from './format';
import { SRecordLine } from './srecLine';

const S19_LANGUAGE_ID = 's19';

const INVALID_LINE_MESSAGE = 'Invalid S-record line';

export class SRecordDocument {
    private _statusBarItem: vscode.StatusBarItem;
    private _diagnostics: vscode.DiagnosticCollection;
    private _disposables: vscode.Disposable[] = [];

    // Parsed lines of the one document currently tracked, updated line by line as the
    // document changes instead of being thrown away and re-parsed.
    private _cache: SRecordLineCache;

    // Cache key for the parse result: document uri + version. TextDocument.version is
    // bumped on every content change (external edits, undo, reload), so a cache hit
    // means the cache matches the document. Cursor and selection changes therefore no
    // longer re-parse the whole file; only a real content change does, and even then
    // only the touched lines are re-parsed.
    private _cachedUri: string | undefined;
    private _cachedVersion: number | undefined;

    // The diagnostics currently held, one entry per line that is invalid. Sparse on
    // purpose: the objects are never modified after creation (vscode.Position is read
    // only, assigning to it throws in the extension host), so a change that moves lines
    // around rebuilds the entries instead of shifting their ranges. Keeping a slot per
    // line was measured in the extension host at 2.13 ms for one newline in a 100000
    // line file that had a single invalid record, because that array was as long as the
    // file and was reallocated by every structural edit.
    private _diagByLine: Map<number, vscode.Diagnostic> = new Map();
    private _diagnosticsDirty: boolean = false;

    // Documents the extension has reported on at least once. Their markers have to keep
    // following their content even while another file has the focus: a document left in
    // the background still changes through undo, a WorkspaceEdit or a reload, and an
    // error that is no longer there must not stay in the Problems panel.
    private _reportedDocs: Set<string> = new Set();

    constructor() {
        this._statusBarItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left);
        this._diagnostics = vscode.languages.createDiagnosticCollection('s19');
        this._cache = new SRecordLineCache();
        // Clear a document's diagnostics once it is closed, so the Problems panel
        // does not keep entries for files that are gone.
        this._disposables.push(vscode.workspace.onDidCloseTextDocument((doc) => {
            this._diagnostics.delete(doc.uri);
            this._reportedDocs.delete(doc.uri.toString());
            // The reopened file starts again at version 1, which could otherwise match
            // the version recorded for the document that was just closed and hand back
            // the previous content as if it were still current.
            if (this._cachedUri === doc.uri.toString()) {
                this._cachedUri = undefined;
                this._cachedVersion = undefined;
                this._cache.rebuild([]);
                this._diagByLine = new Map();
                this._diagnosticsDirty = false;
            }
        }));
    }

    public updateStatusBar() {
        const editor = vscode.window.activeTextEditor;
        if (!editor || editor.document.languageId !== S19_LANGUAGE_ID) {
            this._statusBarItem.hide();
            return;
        }

        const doc = editor.document;
        this._ensureParsed(doc);

        this._statusBarItem.text = `$(file-binary) ${formatSize(this._cache.size)}`;

        // Every answer the status bar needs is already stored as a number per line: no
        // record is parsed here, whatever the size of the file.
        const pos = editor.selection.active;
        if (this._cache.isDataAt(pos.line)) {
            const address = this._cache.charToAddressAt(pos.line, pos.character);
            if (address >= 0) {
                this._statusBarItem.text += ` $(mention) 0x${address.toString(16).toUpperCase()}`;
            }
        }

        const startAddress = this._cache.startAddress;
        if (startAddress !== -1) {
            this._statusBarItem.text += ` Start: 0x${startAddress.toString(16).toUpperCase()}`;
        }

        if (this._cache.numInvalid > 0) {
            this._statusBarItem.text += ` $(error) ${this._cache.numInvalid} invalid`;
        }

        this._statusBarItem.show();
    }

    public goToAddress(address: number): boolean {
        const editor = vscode.window.activeTextEditor;
        if (!editor || editor.document.languageId !== S19_LANGUAGE_ID) {
            return false;
        }

        this._ensureParsed(editor.document);

        for (let i = 0; i < this._cache.length; i++) {
            const char = this._cache.addressToCharAt(i, address);
            if (char >= 0) {
                const pos = new vscode.Position(i, char);
                const sel = new vscode.Selection(pos, pos);
                editor.selection = sel;
                editor.revealRange(sel, vscode.TextEditorRevealType.InCenter);
                return true;
            }
        }

        return false;
    }

    // Repairs the given document, which is not necessarily the one in the active
    // editor. Returns the number of lines actually rewritten.
    public async repair(document: vscode.TextDocument): Promise<number> {
        this._ensureParsed(document);

        const edits: vscode.TextEdit[] = [];
        for (let i = 0; i < this._cache.length; i++) {
            // The scan itself costs one byte test per line; a record is parsed only for
            // the lines that are really about to be rewritten.
            if (!this._cache.isBrokenAt(i)) {
                continue;
            }
            const line = this._cache.parseLineAt(i);
            if (!line || !line.repair()) {
                continue;
            }
            edits.push(new vscode.TextEdit(document.lineAt(i).range, line.toString()));
        }

        if (edits.length === 0) {
            return 0;
        }

        const workspaceEdit = new vscode.WorkspaceEdit();
        workspaceEdit.set(document.uri, edits);
        const applied = await vscode.workspace.applyEdit(workspaceEdit);
        return applied ? edits.length : 0;
    }

    /**
    * Keeps the parse result and the diagnostics of the tracked document in step with
    * the edits that were really made, so that a keystroke costs one line re-parsed
    * instead of the whole file.
    *
    * Called before the status bar is refreshed for the same event.
    */
    public onDocumentChanged(event: vscode.TextDocumentChangeEvent) {
        const doc = event.document;
        const uri = doc.uri.toString();
        if (this._cachedUri !== uri) {
            // Not the document holding the parse: it does not feed the status bar, but
            // if the extension has reported on it once, its markers belong to its own
            // content and have to follow it. This is the file left open in another tab.
            if (doc.languageId === S19_LANGUAGE_ID && this._reportedDocs.has(uri)) {
                this._refreshMarkers(doc);
            }
            return;
        }

        if (doc.version === this._cachedVersion) {
            // Content did not move; VS Code does fire such events.
            this._publishDiagnostics(doc.uri);
            return;
        }

        if (doc.version !== (this._cachedVersion ?? -1) + 1 ||
            event.contentChanges.length !== 1 ||
            !this._applyIncrementally(doc, event.contentChanges[0]!)) {
            // A version we did not see, more than one change at a time, or a change we
            // could not verify: rebuild rather than keep a doubt about the content.
            this._fullParse(doc);
            return;
        }

        this._publishDiagnostics(doc.uri);
    }

    private _ensureParsed(doc: vscode.TextDocument) {
        const uri = doc.uri.toString();
        if (this._cachedUri === uri && this._cachedVersion === doc.version) {
            this._publishDiagnostics(doc.uri);
            return;
        }

        this._fullParse(doc);
    }

    private _fullParse(doc: vscode.TextDocument) {
        const texts: string[] = new Array(doc.lineCount);
        for (let i = 0; i < doc.lineCount; i++) {
            texts[i] = doc.lineAt(i).text;
        }

        this._cache.rebuild(texts);
        this._cachedUri = doc.uri.toString();
        this._cachedVersion = doc.version;
        this._reportedDocs.add(this._cachedUri);
        // What is held belongs to the document it was built for. Comparing a fresh
        // parse with the markers of whichever document was cached before lets a reused
        // Diagnostic object make a different file look already reported: measured, a
        // second file whose invalid line had the same line number and the same length
        // never received a marker at all. Starting from nothing means a full parse
        // always republishes the markers of the document it just read.
        this._diagByLine = new Map();
        this._rebuildDiagnostics(doc);
        // A full parse republishes, always. The map _rebuildDiagnostics compares against
        // was emptied one line above, so a document left with no invalid record looks
        // like nothing changed: nothing was replaced and both maps are empty, which is
        // not dirty, which is no publish. Measured in a real instance, deleting both
        // invalid records of a file with a single edit carrying two changes left both
        // errors sitting on the lines that were empty by then, until the file was closed.
        this._diagnosticsDirty = true;
        this._publishDiagnostics(doc.uri);
    }

    /**
     * Applies a single change to the cache and proves it did the right thing before
     * accepting it: the number of lines and the text of every line it produced have to
     * match the document as it is now. Anything else and the caller rebuilds, so a
     * wrong assumption costs time and can never cost correctness.
     */
    private _applyIncrementally(doc: vscode.TextDocument,
        change: vscode.TextDocumentContentChangeEvent): boolean {

        const applied = this._cache.applyChange({
            startLine: change.range.start.line,
            startChar: change.range.start.character,
            endLine: change.range.end.line,
            endChar: change.range.end.character,
            text: change.text
        });
        if (!applied) {
            return false;
        }

        if (this._cache.length !== doc.lineCount) {
            return false;
        }

        for (let i = applied.startLine; i < applied.startLine + applied.count; i++) {
            if (this._cache.textAt(i) !== doc.lineAt(i).text) {
                return false;
            }
        }

        if (applied.structural) {
            // Lines below the change moved and their diagnostics carry their line
            // number: every slot has to be recomputed.
            this._rebuildDiagnostics(doc);
        } else {
            for (let i = applied.startLine; i < applied.startLine + applied.count; i++) {
                this._refreshDiagnosticSlot(doc, i);
            }
        }

        this._cachedVersion = doc.version;
        return true;
    }

    private _rebuildDiagnostics(doc: vscode.TextDocument) {
        const previous = this._diagByLine;
        const next: Map<number, vscode.Diagnostic> = new Map();
        // Entries that could not be carried over, which is what decides whether the
        // published list really differs from the one already on screen.
        let replaced = 0;

        // The aggregate already knows the common answer: a file without a single
        // invalid record needs neither a scan nor any storage for markers.
        if (this._cache.numInvalid > 0) {
            for (let i = 0; i < doc.lineCount; i++) {
                if (!this._cache.isInvalidAt(i)) {
                    continue;
                }
                const range = doc.lineAt(i).range;
                const known = previous.get(i);
                if (known !== undefined && known.range.end.character === range.end.character) {
                    // Same line, same length: exactly the range it already described.
                    next.set(i, known);
                } else {
                    next.set(i, new vscode.Diagnostic(range,
                        INVALID_LINE_MESSAGE,
                        vscode.DiagnosticSeverity.Error));
                    replaced++;
                }
            }
        }

        // Carried over entries are the same objects for the same lines, so an unchanged
        // count with no replacement means there is nothing new to report.
        if (replaced > 0 || next.size !== previous.size) {
            this._diagnosticsDirty = true;
        }

        this._diagByLine = next;
    }

    // Updates the entry of one line whose content changed but whose number did not.
    private _refreshDiagnosticSlot(doc: vscode.TextDocument, index: number) {
        const current = this._diagByLine.get(index);

        if (!this._cache.isInvalidAt(index)) {
            if (current !== undefined) {
                this._diagByLine.delete(index);
                this._diagnosticsDirty = true;
            }
            return;
        }

        const range = doc.lineAt(index).range;
        // The line number of this entry cannot have changed here, so the length is all
        // there is to compare: an unchanged length means the squiggle stays put.
        if (current !== undefined && current.range.end.character === range.end.character) {
            return;
        }

        this._diagByLine.set(index, new vscode.Diagnostic(range,
            INVALID_LINE_MESSAGE,
            vscode.DiagnosticSeverity.Error));
        this._diagnosticsDirty = true;
    }

    private _publishDiagnostics(uri: vscode.Uri) {
        if (!this._diagnosticsDirty) {
            return;
        }

        const diagnostics: vscode.Diagnostic[] = [];
        this._diagByLine.forEach((diagnostic) => diagnostics.push(diagnostic));
        // A line that turned invalid after a rebuild is appended at the end of the map,
        // so the line order is put back here for a stable Problems panel.
        diagnostics.sort((a, b) => a.range.start.line - b.range.start.line);

        this._diagnostics.set(uri, diagnostics);
        this._diagnosticsDirty = false;
    }

    /**
     * Re-reads a document that does not own the parse cache and publishes its markers
     * again.
     *
     * Nothing is kept from the scan on purpose. The cache holds the text of every line it
     * parsed, which is about 12 MB for a 100000 line file (measured), so a second cached
     * document would mean a second copy of the file; a document in the background is read
     * again instead. Background documents only change through undo, a WorkspaceEdit or a
     * reload, never through typing, so this is not a path anyone can feel. The document
     * that has the focus keeps the incremental path above.
     */
    private _refreshMarkers(doc: vscode.TextDocument) {
        const diagnostics: vscode.Diagnostic[] = [];
        for (let i = 0; i < doc.lineCount; i++) {
            if (new SRecordLine(doc.lineAt(i).text).isInvalid()) {
                diagnostics.push(new vscode.Diagnostic(doc.lineAt(i).range,
                    INVALID_LINE_MESSAGE,
                    vscode.DiagnosticSeverity.Error));
            }
        }

        this._diagnostics.set(doc.uri, diagnostics);
    }

    dispose() {
        this._disposables.forEach(d => d.dispose());
        this._diagnostics.dispose();
        this._statusBarItem.dispose();
    }

    /**
     * A document that opened without taking the focus still gets its markers.
     *
     * Opening a file normally makes it the active editor, which the ordinary path covers.
     * A file restored into another editor group, or opened by another extension through
     * showTextDocument with a viewColumn and no focus, is opened without a selection
     * event: without this it would carry no markers until someone clicked on it.
     */
    public onDocumentOpened(doc: vscode.TextDocument) {
        if (doc.languageId !== S19_LANGUAGE_ID) {
            return;
        }
        const uri = doc.uri.toString();
        if (this._cachedUri === uri) {
            // The tracked document: its parse is published by whatever refreshes the
            // status bar for it, and re-reading every line here would be wasted work.
            return;
        }
        this._reportedDocs.add(uri);
        this._refreshMarkers(doc);
    }
}
