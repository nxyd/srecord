// Integration test entry point: downloads and launches a real VS Code instance
// and runs src/test/integration/*.test.ts inside it.
// Kept separate from the mocha unit tests (out/src/test/*.test.js) because this
// needs a real extension host and a real save pipeline.
import * as path from 'path';
import { runTests } from '@vscode/test-electron';

async function main(): Promise<void> {
    try {
        // __dirname = <repo>/out/src/test/integration → four levels up is the repo root
        const extensionDevelopmentPath = path.resolve(__dirname, '..', '..', '..', '..');
        const extensionTestsPath = path.resolve(__dirname, 'index');

        await runTests({
            extensionDevelopmentPath,
            extensionTestsPath,
            // Optional: SREC_VSCODE_VERSION=1.36.0 exercises the lower bound declared
            // in engines.vscode.
            version: process.env.SREC_VSCODE_VERSION,
            launchArgs: [
                '--disable-extensions',
                '--disable-gpu',
                '--disable-workspace-trust',
                '--skip-welcome',
                '--skip-release-notes'
            ]
        });
    } catch (err) {
        console.error('Failed to start the integration tests:', err);
        process.exit(1);
    }
}

main();
