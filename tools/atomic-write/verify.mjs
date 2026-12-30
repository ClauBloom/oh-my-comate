/** @file Verify atomic file replacement for the Node environment and Edit tool. */
import assert from 'node:assert/strict';
import {chmod, lstat, mkdtemp, open, readFile, readdir, rm, stat, symlink, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {AGENT, SDK} from '../read/runtime-paths.mjs';

/** @const {string} Raw SDK module loaded from the staged runtime. */
const sdkModule = name => import(pathToFileURL(join(SDK, name)).href);

/**
 * Read every directory entry that could be an unpublished temporary file.
 * @param {string} directory Directory to inspect.
 * @return {Promise<string[]>} Leftover temp names.
 */
async function leftovers(directory) {
    return (await readdir(directory)).filter(name => name.startsWith('.omc-atomic-'));
}

/**
 * Exercise atomic replacement directly through ComateNodeExecutionEnv.
 * @param {string} dir Temporary workspace.
 * @return {Promise<void>} All assertions passed.
 */
async function verifyEnvironment(dir) {
    const {ComateNodeExecutionEnv} = await sdkModule('adapters/pi/node-execution-env.js');
    const env = new ComateNodeExecutionEnv({cwd: dir});

    const target = join(dir, 'mode.txt');
    await writeFile(target, 'old-content');
    await chmod(target, 0o751);
    const before = await stat(target);
    const written = await env.writeFile(target, 'new-content');
    assert.equal(written.ok, true, written.error?.message);
    assert.equal(await readFile(target, 'utf8'), 'new-content');
    const after = await stat(target);
    assert.notEqual(after.ino, before.ino, 'write was not published by rename');
    assert.equal(after.mode & 0o777, 0o751, 'permission bits were not preserved');
    assert.deepEqual(await leftovers(dir), []);

    const real = join(dir, 'real.txt');
    const link = join(dir, 'link.txt');
    await writeFile(real, 'before-link');
    await symlink(real, link);
    const linkInfo = await lstat(link);
    const linked = await env.writeFile(link, 'through-link');
    assert.equal(linked.ok, true, linked.error?.message);
    assert.equal((await lstat(link)).isSymbolicLink(), true, 'symlink was replaced');
    assert.equal((await lstat(link)).ino, linkInfo.ino);
    assert.equal(await readFile(real, 'utf8'), 'through-link');

    const visible = join(dir, 'visible.txt');
    await writeFile(visible, 'old-version');
    const oldReader = await open(visible, 'r');
    const replaced = await env.writeFile(visible, 'new-version');
    assert.equal(replaced.ok, true, replaced.error?.message);
    const oldBytes = Buffer.alloc(Buffer.byteLength('old-version'));
    const {bytesRead} = await oldReader.read(oldBytes, 0, oldBytes.length, 0);
    await oldReader.close();
    assert.equal(bytesRead, oldBytes.length);
    assert.equal(oldBytes.toString(), 'old-version', 'an existing reader observed in-place mutation');
    assert.equal(await readFile(visible, 'utf8'), 'new-version');

    const abortedPath = join(dir, 'aborted.txt');
    await writeFile(abortedPath, 'keep-me');
    const controller = new AbortController();
    controller.abort();
    const aborted = await env.writeFile(abortedPath, 'replace-me', controller.signal);
    assert.equal(aborted.ok, false);
    assert.equal(aborted.error.code, 'aborted');
    assert.equal(await readFile(abortedPath, 'utf8'), 'keep-me');

    const directoryResult = await env.writeFile(dir, 'nope');
    assert.equal(directoryResult.ok, false);
    assert.equal(directoryResult.error.code, 'is_directory');

    const nested = join(dir, 'nested/deep/file.txt');
    const created = await env.writeFile(nested, 'created');
    assert.equal(created.ok, true, created.error?.message);
    assert.equal(await readFile(nested, 'utf8'), 'created');
    assert.deepEqual(await leftovers(dir), []);
    assert.deepEqual(await leftovers(join(dir, 'nested/deep')), []);

    console.log('PASS Atomic write rename, open-reader isolation, mode/symlink preservation, abort and cleanup');
}

/**
 * Verify Edit and Write use the atomic replacement path in the real project registry.
 * @param {string} dir Temporary workspace.
 * @return {Promise<void>} All assertions passed.
 */
async function verifyEdit(dir) {
    const {createProjectTools} = await import(pathToFileURL(join(AGENT, 'dist/tools.js')).href);
    const editPath = join(dir, 'edit-target.txt');
    const outputPath = join(dir, 'written.txt');
    const patchPath = join(dir, 'patched.txt');
    const original = 'alpha\nbeta\ngamma\n';
    const patchOriginal = 'one\ntwo\n';
    await writeFile(editPath, original);
    await chmod(editPath, 0o640);
    await writeFile(patchPath, patchOriginal);
    await chmod(patchPath, 0o600);
    const beforeEdit = await stat(editPath);
    const beforePatch = await stat(patchPath);
    const project = createProjectTools(dir, {
        workspaceRoots: [dir],
        homeDirectory: dir,
        stateDirectory: false,
        recordCalls: false,
        fileAllowed(path, intent) {
            return (path === editPath || path === outputPath || path === patchPath)
                && (intent === 'read' || intent === 'write');
        },
    });
    try {
        const readTool = project.tools.find(tool => tool.name === 'read_file' && tool.version === 2);
        const editTool = project.tools.find(tool => tool.name === 'edit_file' && tool.version === 3);
        const patchTool = project.tools.find(tool => tool.name === 'apply_patch');
        assert.ok(readTool, 'read_file V2 missing');
        assert.ok(editTool, 'edit_file V3 missing');
        assert.ok(patchTool, 'apply_patch missing');
        const read = await readTool.execute('read-target', {file_path: editPath});
        assert.ok(read.content[0].text.includes('beta'));
        const oldReader = await open(editPath, 'r');
        const edit = await editTool.execute('edit-target', {
            file_path: editPath,
            old_string: 'beta',
            new_string: 'BETA',
        });
        assert.match(edit.content[0].text, /Edit applied successfully\./);
        const oldBytes = Buffer.alloc(Buffer.byteLength(original));
        const {bytesRead} = await oldReader.read(oldBytes, 0, oldBytes.length, 0);
        await oldReader.close();
        assert.equal(bytesRead, oldBytes.length);
        assert.equal(oldBytes.toString(), original, 'Edit changed content in place');
        assert.equal(await readFile(editPath, 'utf8'), 'alpha\nBETA\ngamma\n');
        const afterEdit = await stat(editPath);
        assert.notEqual(afterEdit.ino, beforeEdit.ino, 'Edit did not rename a new inode');
        assert.equal(afterEdit.mode & 0o777, 0o640);
        assert.deepEqual(await leftovers(dir), []);

        const writeTool = project.tools.find(tool => tool.name === 'write_file' && tool.version === 6);
        assert.ok(writeTool, 'write_file V6 missing');
        const write = await writeTool.execute('write-file', {file_path: outputPath, content: 'written'});
        assert.equal(await readFile(outputPath, 'utf8'), 'written');
        assert.deepEqual(await leftovers(dir), []);

        const patchRead = await readTool.execute('read-patch-target', {file_path: patchPath});
        assert.ok(patchRead.content[0].text.includes('two'));
        const patchReader = await open(patchPath, 'r');
        const patch = await patchTool.execute('apply-patch', `*** Begin Patch
*** Update File: ${patchPath}
@@
-one
+ONE
*** End Patch
`);
        assert.match(patch.content[0].text, /Patch applied successfully\./);
        const oldPatchBytes = Buffer.alloc(Buffer.byteLength(patchOriginal));
        const {bytesRead: patchBytesRead} = await patchReader.read(oldPatchBytes, 0, oldPatchBytes.length, 0);
        await patchReader.close();
        assert.equal(patchBytesRead, oldPatchBytes.length);
        assert.equal(oldPatchBytes.toString(), patchOriginal, 'ApplyPatch changed content in place');
        assert.equal(await readFile(patchPath, 'utf8'), 'ONE\ntwo\n');
        const afterPatch = await stat(patchPath);
        assert.notEqual(afterPatch.ino, beforePatch.ino, 'ApplyPatch did not rename a new inode');
        assert.equal(afterPatch.mode & 0o777, 0o600);
        assert.deepEqual(await leftovers(dir), []);

        console.log('PASS Edit, Write and ApplyPatch publish through atomic rename with stable visible files');
    }
    finally {
        await project.dispose();
    }
}

/** @const {string} Isolated, disposable fixture. */
const DIRECTORY = await mkdtemp(join(tmpdir(), 'omc-atomic-verify-'));
try {
    process.env.HOME = DIRECTORY;
    process.env.COMATE_HOME = join(DIRECTORY, '.comate');
    await verifyEnvironment(DIRECTORY);
    await verifyEdit(DIRECTORY);
}
finally {
    await rm(DIRECTORY, {recursive: true, force: true});
}
