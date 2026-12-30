/** @file Validate the real project tool registry and locally rendered page boundaries. */
import assert from 'node:assert/strict';
import {mkdtemp, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {AGENT, SDK} from './runtime-paths.mjs';

/** @const {number} Whole text block size. */
const MAX_BYTES = 64 * 1024;

/**
 * Verify short, empty and near-boundary reads, including metadata overhead.
 * @param {Function} render SDK page renderer.
 */
function verifyBoundaries(render) {
    const overhead = Buffer.byteLength(render('x', {}).output) - 1;
    for (const delta of [-1, 0, 1]) {
        const input = 'a'.repeat(MAX_BYTES - overhead + delta);
        const result = render(input, {});
        assert.ok(Buffer.byteLength(result.output) <= MAX_BYTES);
        assert.equal(result.metadata.status, delta > 0 ? 'partial' : 'complete');
        if (delta > 0) {
            assert.ok(result.metadata.progress.includes('已读至第 1 行'));
            assert.ok(result.metadata.progress.includes('第 ' + result.metadata.endColumn + ' 列'));
            const tail = render(input, result.metadata.next);
            assert.equal(tail.metadata.status, 'complete');
            assert.equal(result.output.split('→')[1].split('\n')[0].length
                + tail.output.split('→')[1].split('\n')[0].length, input.length);
        }
        else {
            assert.equal(Buffer.byteLength(result.output), MAX_BYTES + delta);
        }
    }
    for (const text of ['', 'a\n', '\n', 'a\r\nb\nc\r\n', '\n\n']) {
        const expected = text ? text.replace(/\r?\n$/, '').split(/\r?\n/) : [];
        const result = render(text, {});
        assert.equal(result.metadata.totalLines, expected.length);
        assert.equal(result.metadata.next, null);
        assert.equal(result.metadata.eof, true);
    }
    const past = render('x\ny', {offset: 3});
    assert.equal(past.metadata.status, 'eof');
    assert.equal(past.metadata.endLine, null);
    assert.ok(!past.output.includes('→'));
    const subrange = render('x\ny\nz', {offset: 2, limit: 1});
    assert.equal(subrange.metadata.eof, false);
    assert.equal(subrange.metadata.next, null);
    for (const input of [{offset: -1}, {limit: 0}, {offset: 1.1}, {column: 3}]) {
        assert.ok(render('🙂a', input).error);
    }
    console.log('PASS 64 KiB ±1 byte, empty files, mixed line endings, EOF, invalid positions and bounded ranges');
}

/**
 * Exercise the original project tool with real host approval, caching and aggregate context policy.
 * @param {string} dir Fresh temporary workspace.
 * @return {Promise<void>} All assertions completed.
 */
async function verifyHost(dir) {
    const [{createProjectTools}, {prepareComateToolResultBatch}, {renderReadPage}] = await Promise.all([
        import(pathToFileURL(join(AGENT, 'dist/tools.js'))),
        import(pathToFileURL(join(SDK, 'runtime/tool-result-presentation.js'))),
        import(pathToFileURL(join(SDK, 'tools/builtin/files/read-page.js'))),
    ]);
    verifyBoundaries(renderReadPage);
    const file = join(dir, 'source.txt');
    const source = '甲\r\n' + '中🙂'.repeat(50000) + '\n尾行';
    await writeFile(file, source);
    let allowed = false;
    const host = createProjectTools(dir, {
        workspaceRoots: [dir],
        homeDirectory: dir,
        stateDirectory: false,

        /**
         * Limit all file actions to this temporary test fixture.
         * @param {string} path File requested.
         * @param {string} intent Requested operation.
         * @return {boolean} Whether the host would grant this request.
         */
        fileAllowed(path, intent) {
            return allowed && path === file && intent === 'read';
        },
    });
    try {
        const read = host.tools.find(tool => tool.name === 'read_file' && tool.version === 2);
        const denied = await read.execute('denied', {file_path: file});
        assert.equal(denied.details.state, 'rejected');
        assert.equal(host.fileEnvironment.fileConsistency.files().length, 0);
        allowed = true;
        const args = {file_path: file, offset: 2, limit: 1};
        const result = await read.execute('first', args);
        assert.equal(result.details.status, 'partial');
        assert.ok(result.details.next.column > 1);
        const body = await host.fileEnvironment.fileConsistency.read(file);
        assert.equal(body.content, source);
        const call = {name: 'Read', id: 'first', arguments: args};
        const message = {...result, role: 'toolResult', toolName: 'Read', toolCallId: 'first', isError: false};
        const [omitted] = prepareComateToolResultBatch([message], [call], 250);
        assert.match(omitted.modelTextOverride, /No lines delivered/);
        assert.match(omitted.modelTextOverride, /"offset":2/);
        assert.ok(!omitted.modelTextOverride.includes('next'));
        assert.ok(!omitted.modelTextOverride.includes('已读至'));
        let part = result;
        let parts = 0;
        let text = '';
        let column = 1;
        while (part) {
            assert.ok(parts < 12);
            const output = part.content[0].text;
            assert.ok(Buffer.byteLength(output) <= MAX_BYTES);
            const row = /^<file>\n +2→([^\n]*)\n<\/file>\n<metadata>(.+)<\/metadata>$/u.exec(output);
            assert.ok(row);
            const metadata = JSON.parse(row[2]);
            assert.equal(metadata.startLine, 2);
            assert.equal(metadata.endLine, 2);
            assert.equal(metadata.startColumn, column);
            assert.equal(metadata.eof, false);
            assert.equal(part.details.progress, metadata.progress);
            assert.equal(part.details.endLine, metadata.endLine);
            assert.deepEqual(part.details.next, metadata.next);
            text += row[1];
            column += Array.from(row[1]).length;
            parts++;
            if (!metadata.next) {
                assert.equal(metadata.status, 'complete');
                break;
            }
            assert.equal(metadata.status, 'partial');
            assert.equal(metadata.endColumn, column - 1);
            assert.ok(metadata.progress.includes('已读至第 2 行'));
            assert.ok(metadata.progress.includes('第 ' + (column - 1) + ' 列'));
            assert.deepEqual(metadata.next, {offset: 2, limit: 1, column});
            part = await read.execute('more' + parts, {file_path: file, ...metadata.next});
        }
        assert.ok(parts > 2);
        assert.equal(text, source.split('\n')[1]);
        await writeFile(file, 'x'.repeat(5 * 1024 * 1024 + 1));
        await assert.rejects(read.execute('too-large', args), /too large|Maximum file size/);
        console.log('PASS V12 registry, approval, snapshot, omission, Unicode progress, 5 MiB guard');
    }
    finally {
        await host.dispose();
    }
}

/** @const {string} Isolated, disposable fixture. */
const DIRECTORY = await mkdtemp(join(tmpdir(), 'read64-host-'));
try {
    process.env.HOME = DIRECTORY;
    process.env.COMATE_HOME = join(DIRECTORY, '.comate');
    await verifyHost(DIRECTORY);
}
finally {
    await rm(DIRECTORY, {recursive: true, force: true});
}
