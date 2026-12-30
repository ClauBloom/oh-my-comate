/**
 * @file Exercise Read through Comate's local v12 engine with scripted replies and isolated files.
 */
import assert from 'node:assert/strict';
import {mkdir, mkdtemp, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {SDK} from './runtime-paths.mjs';

/** @const {number} UTF-8 budget for the complete tool message. */
const PAGE_BYTES = 64 * 1024;

/** @const {Object} Local model descriptor. The scripted stream never uses a network provider. */
const MODEL = {
    id: 'qwen3',
    provider: 'offline',
    name: 'offline',
    input: ['text'],
    api: 'openai-completions',
    contextWindow: 131072,
    maxTokens: 4096,
    reasoning: false,
    cost: {input: 0, output: 0, cacheRead: 0, cacheWrite: 0},
};

/**
 * Load the same engine, tool catalog and request formatter as the local daemon.
 * @returns {Promise<Object>} SDK dependencies.
 */
async function loadSdk() {
    const modules = [
        'runtime/agent-engine',
        'policy/comate-policy',
        'policy/prompts/catalog',
        'policy/mode-registry',
        'context/host/node/bundle',
        'tools/builtin/index',
        'tools/host/node/file-system',
        'adapters/pi/model/request-preparation',
        'adapters/pi/session/pi-jsonl-session-repository',
    ];
    const loaded = await Promise.all(modules.map(name => import(pathToFileURL(join(SDK, name + '.js')).href)));
    return Object.assign({}, ...loaded);
}

/**
 * Check the model-visible schema before it sends its initial request.
 * @param {Array} tools Outgoing tool declarations.
 */
function verifyDeclaration(tools) {
    const read = tools.find(tool => tool.name === 'Read');
    assert.ok(read, 'Missing Read declaration');
    assert.match(read.description, /64\s*ki?b|65,?536/i);
    assert.doesNotMatch(read.description, /2000 lines|2000 characters|48\s*ki?b/i);
    for (const key of ['file_path', 'offset', 'limit', 'column']) {
        assert.ok(read.parameters.properties[key], 'Missing Read parameter ' + key);
    }
}

/**
 * Inspect only the tool text visible to the next model request. Validate every
 * fragment against the original line, including an unfinished Unicode line.
 * @param {Object} message Projected tool result.
 * @param {Object} args Current cursor.
 * @param {Array} lines Input split without line terminators.
 * @param {number} last Requested inclusive last line.
 * @returns {Object} Verified cursor and page statistics.
 */
function inspectPage(message, args, lines, last) {
    const text = message.content.map(block => block.text).join('\n');
    assert.equal(message.isError, false, text.slice(0, 200));
    const bytes = Buffer.byteLength(text, 'utf8');
    assert.ok(bytes <= PAGE_BYTES, 'Over budget, bytes = ' + bytes);
    const match = /^<file>\r?\n([\s\S]*)\r?\n<\/file>\r?\n<metadata>(.*)<\/metadata>\s*$/u.exec(text);
    assert.ok(match, 'Missing Read envelope or metadata, received ' + text.slice(0, 150));
    const {startLine, startColumn, endLine, endColumn, totalLines, status, next, progress, eof} = JSON.parse(match[2]);
    assert.equal(totalLines, lines.length);
    assert.equal(startLine, args.offset ?? 1);
    assert.equal(startColumn, args.column ?? 1);
    const rows = match[1].split(/\r?\n/);
    assert.equal(endLine, startLine + rows.length - 1);
    assert.ok(endLine <= last);
    let offset = startLine;
    let column = args.column ?? 1;
    for (const row of rows) {
        const numbered = /^ *(\d+)→(.*)$/su.exec(row);
        assert.ok(numbered, 'Unnumbered row');
        assert.equal(Number(numbered[1]), offset);
        const source = Array.from(lines[offset - 1]);
        const length = Array.from(numbered[2]).length;
        const end = column - 1 + length;
        assert.ok(length || !source.length, 'Empty fragment of a nonempty line');
        assert.equal(numbered[2], source.slice(column - 1, end).join(''));
        if (end === source.length) {
            offset++;
            column = 1;
        }
        else {
            assert.equal(offset, endLine);
            column = end + 1;
        }
    }
    assert.equal(eof, offset > lines.length);
    if (offset <= last) {
        assert.equal(status, 'partial');
        const expected = {offset};
        assert.ok(progress.includes('已读至第 ' + endLine + ' 行'), progress);
        if (column > 1) {
            assert.equal(endColumn, column - 1);
            assert.ok(progress.includes('第 ' + endColumn + ' 列'), progress);
            expected.column = column;
        }
        else {
            assert.equal(endColumn, undefined);
            assert.doesNotMatch(progress, /第 \d+ 列/);
        }
        if (args.limit !== undefined) {
            expected.limit = last - offset + 1;
        }
        assert.deepEqual(next, expected);
    }
    else {
        assert.equal(status, 'complete');
        assert.equal(next, null);
    }
    return {startLine, startColumn, endLine, endColumn, bytes, status, progress, eof, next};
}

/**
 * Emit a fixed reply or a single Read call.
 * @param {Object|null} args Next request or null at completion.
 * @param {number} index Unique tool sequence number.
 * @returns {Object} Pi-compatible response.
 */
function reply(args, index) {
    const block = args
        ? {type: 'toolCall', name: 'Read', id: 'read_' + index, arguments: args}
        : {type: 'text', text: 'Finished.'};
    const message = {
        role: 'assistant',
        content: [block],
        usage: {input: 12, output: 2, cacheRead: 0, cacheWrite: 0, totalTokens: 14, cost: {...MODEL.cost, total: 0}},
        stopReason: args ? 'toolUse' : 'stop',
        timestamp: Date.now(),
        api: MODEL.api,
        provider: MODEL.provider,
        model: MODEL.id,
    };
    return {

        /**
         * Emit a single completed reply.
         * @returns {AsyncGenerator} Model events.
         */
        async* [Symbol.asyncIterator]() {
            yield {type: 'done', reason: message.stopReason, message};
        },

        /**
         * Resolve the scripted assistant turn.
         * @returns {Promise<Object>} Assistant message.
         */
        async result() {
            return message;
        },
    };
}

/**
 * Run a fresh conversation with no live model. Every continuation is taken
 * directly from the preceding projected tool result.
 * @param {Object} sdk Locally loaded SDK.
 * @param {string} root Temporary test root.
 * @param {Array} fixture Test identifier, input text, first line and line count.
 * @returns {Promise<Object>} Page summary.
 */
async function runCase(sdk, root, fixture) {
    const [name, body, offset, limit] = fixture;
    const lines = body.split(/\r?\n/);
    const last = limit === undefined ? lines.length : offset + limit - 1;
    const dir = join(root, name);
    const home = join(root, name + '-home');
    const file = join(dir, 'sample.txt');
    await Promise.all([mkdir(dir), mkdir(home)]);
    await writeFile(file, body);
    const repo = new sdk.PiJsonlSessionRepository({workspaceRoot: dir, sessionsRoot: join(root, name + '-sessions')});
    let session;
    try {
        session = await repo.open(name, {createIfMissing: true});
        const bundle = sdk.createNodeComateContextBundle({
            workspace: {roots: [dir]},
            homeDirectory: home,
            conversationId: name,
        });
        const policy = new sdk.ComatePolicy({
            catalogRef: sdk.DEFAULT_COMATE_PROMPT_CATALOG_REF,
            prompts: sdk.createDefaultComatePromptCatalog({agentVersion: 12}),
            tools: {gating: {agentVersion: 12, strategy: {hasMcp: false}}},
        });
        const fileEnvironment = sdk.createNodeComateToolEnvironment({rootPath: dir, homeDirectory: home, roots: [dir]});
        const tools = sdk.createComateBuiltinTools({agentVersion: 12, enabledTools: ['read_file'], fileEnvironment});
        const pages = [];
        let cursor = offset === undefined ? {} : {offset, limit};
        let requests = 0;
        const modelStream = {

            /**
             * Use the real outgoing Pi context, never raw session details.
             * @param {Object} input Engine request.
             * @returns {Promise<Object>} Prepared offline request.
             */
            async prepare(input) {
                const call = await sdk.preparePiRequest({}, {}, {}, input);
                return {
                    ...call,

                    /**
                     * Inspect dispatched requests only. Preflight estimates must never advance the cursor.
                     * @returns {Promise<Object>} Scripted events.
                     */
                    async stream() {
                        const context = call.request.context;
                        if (requests) {
                            const result = context.messages.findLast(message => message.role === 'toolResult');
                            assert.equal(result.toolCallId, 'read_' + requests);
                            const page = inspectPage(result, cursor, lines, last);
                            pages.push(page);
                            cursor = page.next;
                        }
                        else {
                            verifyDeclaration(context.tools);
                        }
                        const args = cursor && {...cursor, file_path: file};
                        if (name === 'whole-file' && requests === 0) {
                            assert.deepEqual(args, {file_path: file});
                        }
                        requests++;
                        return reply(args, pages.length + 1);
                    },
                };
            },
        };
        const engine = new sdk.AgentEngine({
            policy,
            model: MODEL,
            modelStream,
            requestBudget: {},
            maxRounds: 16,
            session,
            tools,
            contextProviders: bundle.providers,
            hooks: bundle.hooks,
            modes: sdk.createDefaultComateModeRegistry(),
            workspaceRoots: [dir],
            attachmentResolvers: bundle.attachmentResolvers,
            attachmentPolicy: bundle.attachmentPolicy,
            retry: {maxAttempts: 1, baseDelayMs: 0},
            eventSink: {

                /**
                 * Print local engine failures to aid diagnosis.
                 * @param {Object} event SDK event.
                 * @returns {Promise<void>} Completion.
                 */
                async emit(event) {
                    if (event.type.includes('fail')) {
                        console.error(event.type, event.error?.message);
                    }
                },
            },
        });
        await engine.run({
            mode: 'AGENT',
            sessionId: name,
            runId: 'fixture',
            text: 'Read the requested lines of sample.txt.',
            strategy: {
                workspaceRoots: [dir],
                agentVersion: 12,
                localPermission: 'workspace-write',
                commandSandbox: false,
            },
        });
        assert.equal(cursor, null, 'Did not reach end of requested range');
        assert.ok(pages.length > 0);
        assert.equal(requests, pages.length + 1);
        if (name === 'boundary' || name === 'sixty-kib') {
            assert.equal(pages.length, 1);
            assert.ok(pages[0].bytes > 48 * 1024);
        }
        if (name === 'exact') {
            assert.equal(pages.length, 1);
            assert.equal(pages[0].bytes, PAGE_BYTES);
        }
        if (name === 'one-over') {
            assert.equal(pages.length, 2);
        }
        if (name === 'whole-file') {
            assert.equal(pages.length, 2);
            assert.equal(pages[0].startLine, 1);
            assert.deepEqual(pages[0].next, {offset: pages[0].endLine + 1});
            assert.equal(pages[1].startLine, pages[0].endLine + 1);
            assert.equal(pages[1].endLine, 1000);
            assert.ok(pages[1].eof);
        }
        if (name === 'large-range' || name === 'unicode') {
            assert.ok(pages.length > 2);
        }
        return {name, offset, limit, fileBytes: Buffer.byteLength(body), requests, pages};
    }
    finally {
        await session?.dispose();
        await repo.dispose();
    }
}

/**
 * Isolate the SDK from personal configuration and discard generated files.
 * @returns {Promise<void>} Test suite completion.
 */
async function main() {
    const root = await mkdtemp(join(tmpdir(), 'comate-read64-'));
    try {
        process.env.HOME = root;
        process.env.COMATE_HOME = join(root, '.comate');
        const sdk = await loadSdk();
        const rows = Array.from({length: 5000}, (_, i) => ('L' + (i + 1) + ' ').padEnd(90, 'x'));
        const body = rows.join('\n');
        const {renderReadPage} = await import(pathToFileURL(join(SDK, 'tools/builtin/files/read-page.js')).href);
        const extra = Buffer.byteLength(renderReadPage('x', {offset: 1, limit: 1}).output) - 1;
        const cases = [
            ['exact', 'a'.repeat(PAGE_BYTES - extra), 1, 1],
            ['one-over', 'a'.repeat(PAGE_BYTES - extra + 1), 1, 1],
            ['sixty-kib', 'a'.repeat(60 * 1024), 1, 1],
            ['whole-file', rows.slice(0, 1000).join('\n')],
            ['boundary', body, 1001, 492],
            ['large-range', body, 1001, 2622],
            ['mixed', 'L1\nL2\r\nL3\nL4\r\nL5', 2, 1],
            ['unicode', '中🙂Aα→'.repeat(23000) + '终', 1, 1],
        ];
        const results = await Promise.allSettled(cases.map(fixture => runCase(sdk, root, fixture)));
        for (const result of results) {
            if (result.status === 'rejected') {
                throw result.reason;
            }
            console.log(JSON.stringify(result.value));
        }
    }
    finally {
        await rm(root, {recursive: true, force: true});
    }
}

await main();
