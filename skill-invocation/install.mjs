/** @file Install only on a fresh, private copy of the verified 64 KiB Agent. */
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {lstatSync, readFileSync, realpathSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import assert from 'node:assert/strict';

/** @const {string} Staged SDK. */
const ROOT = realpathSync(process.argv[2]);

/** @const {string} Source package. */
const HERE = fileURLToPath(new URL('./', import.meta.url));
assert.ok(!ROOT.includes('.app/') && ROOT.endsWith('/node_modules/@comate/agent-sdk/dist'));

/**
 * Protect against a new SDK version or a link back to the application.
 * @param {string} file Relative source path.
 * @param {string} hash Expected SHA-256.
 * @return {string} Source text.
 */
function source(file, hash) {
    const path = join(ROOT, file);
    assert.equal(realpathSync(path), path);
    assert.equal(lstatSync(path).nlink, 1);
    const value = readFileSync(path, 'utf8');
    assert.equal(createHash('sha256').update(value).digest('hex'), hash, 'Unsupported revision of ' + file);
    return value;
}

/**
 * Require exactly one insertion point.
 * @param {string} content Source.
 * @param {string} marker Unique start.
 * @param {string} value New source.
 * @return {string} Patched source.
 */
function patch(content, marker, value) {
    assert.equal(content.split(marker).length, 2, marker);
    return content.replace(marker, () => value);
}

/** @const {string} Provider. */
const PROVIDER = 'context/capability/catalog-provider.js';

/** @const {string} Tool entry point. */
const TOOL = 'tools/skills/invocation.js';

/** @const {string} Generated declaration. */
const SCHEMA = 'tools/builtin/catalog/generated/loop-v2-definitions.js';

/** @const {string} Loader. */
const REGISTRY = 'tools/host/node/skill-registry.js';

let provider = source(PROVIDER, '9aac1b9afa16938c94fb49eb6d4f0a36c54e80a3027469052ad31621cb0fe019');
let invocation = source(TOOL, '4a644012580556a6b29ac36c69957ea35b3b84d4e2bac27a19135bbad256c8f7');
let schema = source(SCHEMA, '5bd3be4de531d4b42c7bcb46cd01dd7cca3cae8437a3dca6ff0999cf911bdb45');
provider = "import {createSkillRanker, userQuery} from '../../tools/skills/recommend.mjs';\n" + provider;
provider = patch(provider, 'function createView(options) {',
    'function createView(options) {\n    const rank = createSkillRanker();');
provider = patch(provider, 'const content = renderSkillCatalog(orderedSkills);', `const picks = visibility.version >= 12
                    ? rank(orderedSkills, userQuery(input.request)).map(row => row.skill)
                    : orderedSkills;
                const content = renderSkillCatalog(picks);`);
provider = patch(provider, 'fingerprint(orderedSkills)', 'fingerprint(picks)');
invocation = "import {createSkillRanker} from './recommend.mjs';\n"
    + "import {isSkillAdvertised} from './registry.js';\n" + invocation;
invocation = patch(invocation, 'const input = objectArguments(params);', `const input = objectArguments(params);
    if (input.query !== undefined) {
        if (input.name || input.path || typeof input.query !== 'string' || !input.query.trim()) {
            throw new Error('Provide a query to search, or use name to load an exact skill.');
        }
        return {query: input.query.trim()};
    }`);
invocation = patch(invocation, 'export function createComateSkillImplementation(registry, options = {}) {',
    'export function createComateSkillImplementation(registry, options = {}) {\n    const rank = createSkillRanker();');
invocation = patch(invocation, 'const skill = await registry.load(', `if (input.query) {
            const catalog = await registry.list({
                sessionId: options.sessionId || 'local',
                phase: 'initial',
                mode: 'AGENT',
                signal,
            });
            const found = rank(catalog.skills.filter(isSkillAdvertised), input.query);
            const matches = found.map(({skill}) => ({name: skill.name, description: skill.description}));
            return textResult(JSON.stringify({matches}), {search: true, count: matches.length});
        }
        const skill = await registry.load(`);

/** @const {RegExp} Match the current V12 declaration only. */
const LINE = /^(\s+3: )(\{ "category": "skill", "name": "skill", [^\n]+\}),$/m;

/** @const {RegExpMatchArray} Exact catalog entry. */
const ORIGINAL = schema.match(LINE);
assert.ok(ORIGINAL);

/** @const {Object} Existing Skill tool retains loading by name. */
const DEF = JSON.parse(ORIGINAL[2]);
DEF.description = [
    'Use a matching skill by exact name to load its instructions.',
    'Suggested skills are ranked for this request. Other skills remain available.',
    'For a specialized task without a suitable suggestion, optionally send query alone to search',
    'visible skills (up to three matches). A search does not load any instructions.',
    'Skip skill search for routine reading, editing or unrelated tasks.',
].join(' ');
DEF.input_schema.properties.query = {type: 'string', description: 'Search phrase. Omit name and path for a search.'};
delete DEF.input_schema.required;
schema = patch(schema, ORIGINAL[0], ORIGINAL[1] + JSON.stringify(DEF) + ',');
execFileSync(process.execPath, [join(HERE, 'apply-cache.mjs'), ROOT]);
let registry = readFileSync(join(ROOT, REGISTRY), 'utf8');
let changed = 0;
registry = registry.replace(/\. Available skills: \$\{[^\n]+?\}/g, () => {
    changed++;
    return '. Search by query or check the name.';
});
assert.equal(changed, 3);
registry = registry.replace(/\n +const available = (?:\[|catalog\(files\))[\s\S]*?;\n(?= +throw new Error)/g, '\n');
writeFileSync(join(ROOT, 'tools/skills/recommend.mjs'), readFileSync(join(HERE, 'recommend.mjs')), {flag: 'wx'});
for (const [file, text] of [[PROVIDER, provider], [TOOL, invocation], [SCHEMA, schema], [REGISTRY, registry]]) {
    writeFileSync(join(ROOT, file), text);
    execFileSync(process.execPath, ['--check', join(ROOT, file)]);
}
execFileSync(process.execPath, [join(HERE, 'apply-watch.mjs'), ROOT], {stdio: 'inherit'});
execFileSync(process.execPath, [join(HERE, 'apply-hooks.mjs'), ROOT], {stdio: 'inherit'});
