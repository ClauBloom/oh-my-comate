#!/usr/bin/env node
/** @file Read, validate and sync the version shared by plugin.json and package.json. */
import {readFileSync, writeFileSync} from 'node:fs';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const FILES = ['plugin.json', 'package.json'];
const SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;

/**
 * Read a JSON file from the repository root.
 * @param {string} file File name.
 * @return {Object} Parsed object.
 */
function readJson(file) {
    try {
        return JSON.parse(readFileSync(join(ROOT, file), 'utf8'));
    }
    catch (error) {
        throw new Error(`Cannot read ${file}: ${error instanceof Error ? error.message : String(error)}`);
    }
}

/**
 * Write a JSON file with the repository's formatting.
 * @param {string} file File name.
 * @param {Object} value Parsed object.
 * @return {void}
 */
function writeJson(file, value) {
    writeFileSync(join(ROOT, file), `${JSON.stringify(value, null, 2)}\n`);
}

/**
 * Validate a semantic version string.
 * @param {unknown} value Candidate version.
 * @param {string=} label Error context.
 * @return {string} Validated version.
 */
function assertVersion(value, label = 'version') {
    if (typeof value !== 'string' || !SEMVER.test(value)) {
        throw new Error(`Invalid ${label}: ${String(value)}`);
    }
    return value;
}

/**
 * Print and validate the current version, optionally against an expected tag version.
 * @param {string=} expected Expected version without a leading v.
 * @return {void}
 */
function check(expected) {
    const plugin = readJson('plugin.json');
    const pkg = readJson('package.json');
    const pluginVersion = assertVersion(plugin.version, 'plugin.json version');
    const packageVersion = assertVersion(pkg.version, 'package.json version');
    if (pluginVersion !== packageVersion) {
        throw new Error(`Version mismatch: plugin.json=${pluginVersion}, package.json=${packageVersion}`);
    }
    if (expected !== undefined) {
        const wanted = assertVersion(String(expected).replace(/^v/, ''), 'expected version');
        if (pluginVersion !== wanted) {
            throw new Error(`Release version mismatch: tag=${wanted}, plugin.json=${pluginVersion}`);
        }
    }
    console.log(`Version ${pluginVersion} OK`);
}

/**
 * Copy package.json's version into plugin.json; used by the npm version lifecycle.
 * @return {void}
 */
function sync() {
    const pkg = readJson('package.json');
    const version = assertVersion(pkg.version, 'package.json version');
    const plugin = readJson('plugin.json');
    if (plugin.version !== version) {
        plugin.version = version;
        writeJson('plugin.json', plugin);
        console.log(`Synced plugin.json version -> ${version}`);
    }
    else {
        console.log(`plugin.json already at ${version}`);
    }
}

/**
 * Set both manifest versions explicitly.
 * @param {string} value New semantic version.
 * @return {void}
 */
function set(value) {
    const version = assertVersion(value, 'version');
    for (const file of FILES) {
        const value = readJson(file);
        value.version = version;
        writeJson(file, value);
    }
    console.log(`Set plugin.json and package.json version -> ${version}`);
}

const [command = 'show', argument] = process.argv.slice(2);
try {
    switch (command) {
        case 'show':
            check();
            break;
        case 'check':
            check(argument);
            break;
        case 'sync':
            sync();
            break;
        case 'set':
            if (!argument) {
                throw new Error('Usage: node scripts/version.mjs set <version>');
            }
            set(argument);
            break;
        default:
            throw new Error('Usage: node scripts/version.mjs [show|check [version]|sync|set <version>]');
    }
}
catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
}
