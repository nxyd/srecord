import * as vscode from 'vscode';
import { parseAddress } from './address';
import { SRecordDocument } from './srecDoc';

const S19_LANGUAGE_ID = 's19';

export function activate(context: vscode.ExtensionContext) {
    const srecDoc = new SRecordDocument();
    const controller = new SRecordDocumentController(srecDoc);

    const findDisposable = vscode.commands.registerCommand('SRecord.Find', async () => {
        const editor = activeS19Editor();
        if (!editor) {
            vscode.window.showErrorMessage('This command is only available in Motorola S-Record files.');
            return;
        }

        const input = await vscode.window.showInputBox({
            prompt: 'Type an address to find (start with 0x)',
            placeHolder: '0x1000',
            validateInput: (value) => parseAddress(value) === undefined ?
                'Enter a hexadecimal address, e.g. 0x1000' : undefined
        });

        // Pressing Escape leaves input undefined: return silently instead of
        // reporting a format error.
        if (input === undefined) {
            return;
        }

        const address = parseAddress(input);
        if (address === undefined) {
            vscode.window.showErrorMessage('Wrong address format.');
            return;
        }

        if (!srecDoc.goToAddress(address)) {
            vscode.window.showWarningMessage(`The address 0x${address.toString(16).toUpperCase()} was not found.`);
        }
    });

    const repairDisposable = vscode.commands.registerCommand('SRecord.Repair', async () => {
        const editor = activeS19Editor();
        if (!editor) {
            vscode.window.showErrorMessage('This command is only available in Motorola S-Record files.');
            return;
        }

        const nbRep = await srecDoc.repair(editor.document);
        if (nbRep === 1) {
            vscode.window.showInformationMessage('1 record has been repaired.');
        } else if (nbRep > 1) {
            vscode.window.showInformationMessage(`${nbRep} records have been repaired.`);
        } else {
            vscode.window.showInformationMessage('Nothing has been done.');
        }
    });

    context.subscriptions.push(srecDoc);
    context.subscriptions.push(controller);
    context.subscriptions.push(findDisposable);
    context.subscriptions.push(repairDisposable);
}

export function deactivate() {
}

// With no editor open, activeTextEditor is undefined (the command palette can still
// run commands), so reading .document directly would throw a TypeError. All command
// handlers go through this helper instead.
function activeS19Editor(): vscode.TextEditor | undefined {
    const editor = vscode.window.activeTextEditor;
    if (!editor || editor.document.languageId !== S19_LANGUAGE_ID) {
        return undefined;
    }
    return editor;
}

class SRecordDocumentController {
    private _srecDoc: SRecordDocument;
    private _disposable: vscode.Disposable;
    // Documents currently being repaired on save, so that the save triggered by
    // repair does not fire onDidSaveTextDocument again and loop.
    private _repairingOnSave: Set<string>;

    constructor(srecDoc: SRecordDocument) {
        this._srecDoc = srecDoc;
        this._repairingOnSave = new Set<string>();
        this._srecDoc.updateStatusBar();

        const subscriptions: vscode.Disposable[] = [];
        vscode.window.onDidChangeActiveTextEditor(this._onEdit, this, subscriptions);
        vscode.window.onDidChangeTextEditorSelection(this._onEdit, this, subscriptions);
        vscode.workspace.onDidSaveTextDocument(this._onSave, this, subscriptions);
        vscode.workspace.onDidChangeTextDocument(this._onDocChange, this, subscriptions);
        vscode.workspace.onDidOpenTextDocument(this._onOpen, this, subscriptions);

        this._disposable = vscode.Disposable.from(...subscriptions);
    }

    dispose() {
        this._disposable.dispose();
    }

    private _onEdit() {
        this._srecDoc.updateStatusBar();
    }

    // A content change does not necessarily move the cursor: an edit at the end of
    // the file, an undo, or a reload from disk fires no selection event at all
    // (measured in a real VS Code instance: 0 selection events, 2 document events).
    // Without this listener the status bar and the squiggles keep describing the
    // previous content, which can leave an error squiggle on a record that is
    // perfectly valid now, and miss an invalid record that was just added.
    private _onDocChange(event: vscode.TextDocumentChangeEvent) {
        const doc = event.document;
        if (doc.languageId !== S19_LANGUAGE_ID) {
            return;
        }
        // Keep the parsed lines and the squiggles in step with what was really typed:
        // this is where a keystroke stops costing a re-parse of the whole file.
        this._srecDoc.onDocumentChanged(event);

        const editor = vscode.window.activeTextEditor;
        if (!editor || editor.document.uri.toString() !== doc.uri.toString()) {
            // Only the document on screen feeds the status bar
            return;
        }
        this._srecDoc.updateStatusBar();
    }

    // A document opened without taking the focus - restored into another editor group, or
    // opened by another extension in a view column - is not the active editor, so nothing
    // else would give it markers until it was clicked on.
    private _onOpen(doc: vscode.TextDocument) {
        this._srecDoc.onDocumentOpened(doc);
    }

    private async _onSave(document: vscode.TextDocument) {
        // The saved document is not necessarily the one in the active editor: the
        // document carried by the event is the one to act on.
        if (document.languageId !== S19_LANGUAGE_ID) {
            return;
        }
        if (!vscode.workspace.getConfiguration('srecord').get<boolean>('repairOnSave', false)) {
            return;
        }

        const key = document.uri.toString();
        if (this._repairingOnSave.has(key)) {
            return;
        }

        this._repairingOnSave.add(key);
        try {
            const nbRep = await this._srecDoc.repair(document);
            if (nbRep > 0 && document.isDirty) {
                await document.save();
            }
        } catch (err) {
            // The result of a save listener is discarded, so a rejection here would become
            // an unhandled promise rejection rather than anything the user could read: a
            // read-only file, or a document closed while the repair was being applied.
            vscode.window.showErrorMessage('S-record repair on save failed: ' +
                (err instanceof Error ? err.message : String(err)));
        } finally {
            this._repairingOnSave.delete(key);
        }
    }
}
