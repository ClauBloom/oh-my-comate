/** @file Install the metadata cache into an isolated SDK copy only. */
import {createHash} from 'node:crypto';
import {lstat, readFile, realpath, writeFile} from 'node:fs/promises';
import {join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

/** @const {string} Verified iDev 4.6.2/4.6.3 registry digest. */
const EXPECTED = '18595ff947104eb56803f12c7affcc3fd6cd3f07aea788e2a559afca68b209b4';

/**
 * Refuse installed apps, symbolic directory paths and hard-linked sources.
 * @param {string} root SDK dist in a private staging tree.
 * @return {Promise<void>} Install the registry patch.
 */
async function install(root) {
    const directory = join(root, 'tools/host/node');
    const real = await realpath(directory);
    if (real.includes('.app/') || real !== join(await realpath(root), 'tools/host/node')) {
        throw new Error('Expected an isolated SDK directory outside an app bundle');
    }
    const file = join(directory, 'skill-registry.js');
    const info = await lstat(file);
    if (!info.isFile() || info.nlink !== 1) {
        throw new Error('Expected a private regular copy of the registry');
    }
    const original = await readFile(file, 'utf8');
    if (createHash('sha256').update(original).digest('hex') !== EXPECTED) {
        throw new Error('Unexpected Skill registry revision. Build a fresh supported copy.');
    }
    const lines = original.split('\n');
    const patches = [
        [54, '    const skillMetadata = createSkillMetadataCache(readSource);\n    const sessions = new Map();'],
        [90, '        for (const {source, parsed} of await skillMetadata.scan(sources)) {'],
        [92, ''],
        [101, '                const fullName = await skillMetadata.fullName(source.directory);'],
    ];
    for (const [line, replacement] of patches) {
        lines[line - 1] = replacement;
    }
    lines.unshift('import {createSkillMetadataCache} from \'./skill-metadata-cache.js\';');
    const helper = fileURLToPath(new URL('./skill-metadata-cache.js', import.meta.url));
    const content = await readFile(helper);
    await writeFile(join(directory, 'skill-metadata-cache.js'), content, {flag: 'wx', mode: 0o600});
    await writeFile(file, lines.join('\n'));
}

if (process.argv.length !== 3) {
    throw new Error('Usage: node apply-cache.mjs PATH_TO_STAGED_SDK_DIST');
}
await install(resolve(process.argv[2]));
