/** @file Install atomic file replacement into a fresh staged Agent. */
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {lstatSync, readFileSync, realpathSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import assert from 'node:assert/strict';

/** @const {string} Directory holding this installer and atomic-write.js. */
const HERE = fileURLToPath(new URL('./', import.meta.url));

/** @const {string} Staged Agent root. */
const AGENT = realpathSync(process.argv[2]);
assert.ok(!AGENT.includes('.app/'));

/** @const {string} Staged SDK root. */
const SDK = realpathSync(join(AGENT, 'node_modules/@comate/agent-sdk/dist'));
assert.ok(!SDK.includes('.app/') && SDK.endsWith('/node_modules/@comate/agent-sdk/dist'));

/**
 * Read one supported source file after verifying its exact hash.
 * @param {string} root File root.
 * @param {string} file Relative path.
 * @param {string} hash Expected SHA-256.
 * @return {string} Source text.
 */
function source(root, file, hash) {
    const path = join(root, file);
    assert.equal(realpathSync(path), path);
    assert.equal(lstatSync(path).nlink, 1);
    const value = readFileSync(path, 'utf8');
    assert.equal(createHash('sha256').update(value).digest('hex'), hash, 'Unsupported revision of ' + file);
    return value;
}

/**
 * Replace exactly one occurrence of an exact marker.
 * @param {string} text Source text.
 * @param {string} marker Exact original text.
 * @param {string} value Replacement text.
 * @return {string} Patched text.
 */
function replaceOnce(text, marker, value) {
    assert.equal(text.split(marker).length, 2, 'Unexpected SDK marker: ' + marker.slice(0, 120));
    return text.replace(marker, () => value);
}

/** @const {string} Node execution environment adapter. */
const ENVIRONMENT = 'adapters/pi/node-execution-env.js';

/** @const {string} New helper copied into the SDK. */
const HELPER = 'adapters/pi/atomic-write.js';

let environment = source(SDK, ENVIRONMENT, '8c95d7a640701af4817c62f5c1b9704f58d9a7d1e85d39f99dc034057587ae42');

environment = replaceOnce(environment,
    `import { NodeExecutionEnv } from '@earendil-works/pi-agent-core/node';
import { basename } from 'node:path';`,
    `import { NodeExecutionEnv } from '@earendil-works/pi-agent-core/node';
import { basename } from 'node:path';
import { atomicWriteComateFile } from './atomic-write.js';`);

environment = replaceOnce(environment,
    `    async listDir(path, signal) {
        const result = await super.listDir(path, signal);
        if (result.ok)
            for (const entry of result.value)
                entry.name = basename(entry.path);
        return result;
    }
}`,
    `    async listDir(path, signal) {
        const result = await super.listDir(path, signal);
        if (result.ok)
            for (const entry of result.value)
                entry.name = basename(entry.path);
        return result;
    }
    async writeFile(path, content, abortSignal) {
        return atomicWriteComateFile(this.cwd, path, content, abortSignal);
    }
}`);

writeFileSync(join(SDK, HELPER), readFileSync(join(HERE, 'atomic-write.js')), {flag: 'wx'});
for (const file of [join(SDK, HELPER), join(SDK, ENVIRONMENT)]) {
    if (file === join(SDK, ENVIRONMENT)) {
        writeFileSync(file, environment);
    }
    execFileSync(process.execPath, ['--check', file]);
}
