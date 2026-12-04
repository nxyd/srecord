// Runs the integration cases inside the real extension host process, through
// extensionTestsPath set by runTest.ts.
import * as fs from 'fs';
import * as path from 'path';
import Mocha = require('mocha');

export function run(): Promise<void> {
    const mocha = new Mocha({
        ui: 'tdd',
        color: true,
        timeout: 60000
    });

    const testsRoot = __dirname;
    const files = fs.readdirSync(testsRoot)
        .filter((name) => name.endsWith('.test.js'))
        .sort();

    files.forEach((name) => mocha.addFile(path.resolve(testsRoot, name)));

    return new Promise<void>((resolve, reject) => {
        try {
            const runner = mocha.run((failures: number) => {
                if (failures > 0) {
                    reject(new Error(`${failures} integration test(s) failed`));
                } else {
                    resolve();
                }
            });
            // Fail loudly when nothing was loaded, otherwise it would silently "pass".
            if (runner.suite.suites.length === 0 && runner.suite.tests.length === 0) {
                reject(new Error('no integration test case was loaded'));
            }
        } catch (err) {
            reject(err);
        }
    });
}
