#!/usr/bin/env node
/** @file Build the distributable plugin archive from the working tree. */
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {runtimeFiles} from './install-plugin.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PLUGIN_NAME = 'oh-my-comate';
const SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
const EXCLUDED_PREFIXES = ['.github/', '.comate/', 'dist/'];

/**
 * Parse command line options.
 * @param {string[]} argv Arguments after the script name.
 * @return {{output?: string}} Parsed options.
 */
function parseArgs(argv) {
    const options = {};
    for (let index = 0; index < argv.length; index++) {
        const arg = argv[index];
        if (arg === '--output' || arg === '-o') {
            const value = argv[++index];
            if (!value) {
                throw new Error('Missing value for --output');
            }
            options.output = value;
        }
        else if (arg === '--help' || arg === '-h') {
            console.log('Usage: node scripts/package.mjs [--output <path.zip>]');
            process.exit(0);
        }
        else {
            throw new Error(`Unknown option: ${arg}`);
        }
    }
    return options;
}

/**
 * Read a required JSON manifest.
 * @param {string} file File name.
 * @return {Object} Parsed manifest.
 */
function readJson(file) {
    return JSON.parse(readFileSync(join(ROOT, file), 'utf8'));
}

/**
 * List working-tree files tracked or unignored by Git.
 * @return {string[]} Relative paths.
 */
function listFiles() {
    const output = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], {
        cwd: ROOT,
        encoding: 'utf8',
    });
    return output
        .split('\0')
        .filter(Boolean)
        .filter(file => !EXCLUDED_PREFIXES.some(prefix => file.startsWith(prefix)))
        .filter(file => !file.split('/').includes('.DS_Store'))
        .filter(file => existsSync(join(ROOT, file)));
}

/**
 * Package the plugin into a versioned zip archive.
 * @return {void}
 */
function main() {
    const options = parseArgs(process.argv.slice(2));
    const plugin = readJson('plugin.json');
    const pkg = readJson('package.json');
    if (plugin.name !== PLUGIN_NAME || pkg.name !== PLUGIN_NAME) {
        throw new Error(`Expected plugin/package name ${PLUGIN_NAME}`);
    }
    if (typeof plugin.version !== 'string' || !SEMVER.test(plugin.version)) {
        throw new Error(`Invalid plugin.json version: ${String(plugin.version)}`);
    }
    if (plugin.version !== pkg.version) {
        throw new Error(`Version mismatch: plugin.json=${plugin.version}, package.json=${pkg.version}`);
    }
    const version = plugin.version;
    const archive = options.output
        ? resolve(process.cwd(), options.output)
        : join(ROOT, 'dist', `${PLUGIN_NAME}-${version}.zip`);
    const files = listFiles();
    for (const required of [...runtimeFiles, 'README.md', 'scripts/install-plugin.mjs']) {
        if (!files.includes(required)) {
            throw new Error(`Required file missing from package: ${required}`);
        }
    }
    const stageRoot = mkdtempSync(join(tmpdir(), 'omc-package-'));
    const stage = join(stageRoot, PLUGIN_NAME);
    try {
        for (const file of files) {
            const target = join(stage, file);
            mkdirSync(dirname(target), {recursive: true});
            cpSync(join(ROOT, file), target, {preserveTimestamps: true});
        }
        mkdirSync(dirname(archive), {recursive: true});
        rmSync(archive, {force: true});
        execFileSync('zip', ['-qr', '-X', archive, PLUGIN_NAME], {cwd: stageRoot});
    }
    finally {
        rmSync(stageRoot, {recursive: true, force: true});
    }
    const digest = createHash('sha256').update(readFileSync(archive)).digest('hex');
    console.log(`Packaged ${archive}`);
    console.log(`Version ${version}, ${files.length} files, ${statSync(archive).size} bytes`);
    console.log(`SHA-256 ${digest}`);
}

try {
    main();
}
catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
}
