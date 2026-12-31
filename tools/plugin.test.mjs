import assert from 'node:assert/strict';
import {execFileSync, spawn} from 'node:child_process';
import {once} from 'node:events';
import {
    chmodSync, linkSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync,
    statSync, symlinkSync, writeFileSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createInterface} from 'node:readline';
import {test} from 'node:test';
import {fileURLToPath} from 'node:url';
import {createFileSuite} from './files/suite.mjs';
import {createCommandSuite} from './bash/suite.mjs';
import {installProjectPlugin} from '../scripts/install-plugin.mjs';
import mcp from '../mcps/omc.json' with {type: 'json'};
import hooks from '../hooks/hooks.json' with {type: 'json'};

const plugin = fileURLToPath(new URL('../', import.meta.url));
const snapshot = output => /^snapshot: ([\w-]+)/.exec(output)[1];

function fixture(t) {
    const temp = mkdtempSync(join(tmpdir(), 'omc-tools-'));
    t.after(() => rmSync(temp, {recursive: true, force: true}));
    const root = join(temp, 'test project');
    mkdirSync(root);
    return root;
}

test('project install will not overwrite an existing plugin or follow a redirected config directory', t => {
    const root = fixture(t);
    const target = installProjectPlugin(plugin, root);
    assert.equal(JSON.parse(readFileSync(join(target, 'plugin.json'))).name, 'oh-my-comate');
    assert.throws(() => installProjectPlugin(plugin, root), /Plugin exists/);
    const project = join(root, 'another');
    mkdirSync(project);
    symlinkSync(root, join(project, '.comate'));
    assert.throws(() => installProjectPlugin(plugin, project), /symlink/);
});

test('Read64 paginates Unicode, binds snapshots to a path and detects external changes', t => {
    const root = fixture(t);
    const call = createFileSuite(root);
    const file = join(root, 'one');
    const content = '\u{1F4A1}'.repeat(20_000) + '\nlast';
    writeFileSync(file, content);
    writeFileSync(join(root, 'two'), content);
    const first = call('Read64', {file_path: 'one'});
    const next = JSON.parse(first.match(/<metadata>(.+)<\/metadata>/)[1]).next;
    const id = snapshot(first);
    assert.ok(next.column > 1);
    const page = {file_path: file, ...next, snapshot: id};
    assert.match(call('Read64', page), /last/);
    const edit = {file_path: file, old_string: 'last', new_string: 'updated'};
    assert.throws(() => call('EditSafe', edit), /Read64/);
    assert.throws(() => call('EditSafe', {...edit, file_path: 'two', snapshot: id}), /Read64/);
    assert.throws(() => createFileSuite(root)('EditSafe', {...edit, snapshot: id}), /Read64/);
    writeFileSync(file, 'external last');
    assert.throws(() => call('Read64', page), /changed/);
    assert.throws(() => call('EditSafe', {...edit, snapshot: id}), /changed/);
    assert.equal(readFileSync(file, 'utf8'), 'external last');
});

test('EditSafe preserves BOM, mode and line endings; handles literal replacement, deletion and undo', t => {
    const root = fixture(t);
    const call = createFileSuite(root);
    const file = join(root, 'source');
    const content = '\uFEFFvalue\r\nvalue\r\n';
    writeFileSync(file, content);
    chmodSync(file, 0o750);
    const before = statSync(file);
    const id = snapshot(call('Read64', {file_path: file}));
    const edit = {snapshot: id, file_path: file, old_string: 'value', new_string: '$&'};
    assert.throws(() => call('EditSafe', edit), /Multiple/);
    const updated = snapshot(call('EditSafe', {...edit, replace_all: true}));
    assert.notEqual(statSync(file).ino, before.ino);
    assert.equal(statSync(file).mode, before.mode);
    assert.equal(readFileSync(file, 'utf8'), '\uFEFF$&\r\n$&\r\n');
    assert.throws(() => call('EditSafe', edit), /Read64/);
    const restored = snapshot(call('EditSafe', {file_path: file, snapshot: updated, undo: true}));
    assert.equal(readFileSync(file, 'utf8'), content);
    call('EditSafe', {...edit, snapshot: restored, replace_all: true, new_string: ''});
    assert.equal(readFileSync(file, 'utf8'), '\uFEFF\r\n\r\n');
});

test('Read64 and EditSafe reject unsafe targets, invalid pages and invalid rewrites', t => {
    const root = fixture(t);
    const call = createFileSuite(root);
    const outside = join(root, '..', 'outside');
    writeFileSync(outside, 'private');
    symlinkSync(outside, join(root, 'link'));
    symlinkSync(join(root, '..'), join(root, 'linked-dir'));
    linkSync(outside, join(root, 'hardlink'));
    writeFileSync(join(root, 'binary'), Buffer.from([255, 0]));
    for (const file_path of ['../outside', outside, 'link', 'linked-dir/outside', 'hardlink', '.git/config', 'binary']) {
        assert.throws(() => call('Read64', {file_path}));
    }
    const file_path = join(root, 'code');
    writeFileSync(file_path, 'x'.repeat(4096));
    assert.throws(() => call('Read64', {file_path, column: 0}), /positive integer/);
    const args = {file_path, snapshot: snapshot(call('Read64', {file_path})), old_string: 'x', replace_all: true};
    assert.throws(() => call('EditSafe', {...args, new_string: 'x'.repeat(4096)}), /5 MiB/);
    chmodSync(file_path, 0o444);
    assert.throws(() => call('EditSafe', {...args, new_string: 'y'}), /read-only/);
    assert.equal(readFileSync(file_path, 'utf8'), 'x'.repeat(4096));
});

test('PreToolUse denies only native aliases and sends plugin operations to host approval', () => {
    const resolve = name => hooks.hooks.PreToolUse.filter(group => new RegExp(group.matcher).test(name));
    for (const name of ['Read', 'read_file', 'Edit', 'edit_file', 'StrReplace', 'Bash', 'run_command']) {
        assert.deepEqual(resolve(name).map(g => g.hooks[0].id), ['omc-deny-native']);
    }
    for (const name of ['Read64', 'EditSafe', 'BashEnhanced']) {
        assert.deepEqual(resolve('mcp__omc__' + name).map(g => g.hooks[0].id), ['omc-confirm-tool']);
    }
    for (const name of ['mcp__other__Read', 'Write', 'apply_patch', 'StopTask', 'Grep']) {
        assert.equal(resolve(name).length, 0);
    }
    for (const group of hooks.hooks.PreToolUse) {
        const [hook] = group.hooks;
        assert.equal(hook.onFailure, 'block');
        const [node, ...args] = hook.command.split(' ');
        const input = JSON.stringify({tool_input: {command: 'pwd', working_directory: './project'}});
        const result = JSON.parse(execFileSync(node, args, {cwd: plugin, input}));
        assert.equal(result.hookSpecificOutput.permissionDecision, hook.id === 'omc-deny-native' ? 'deny' : 'ask');
        if (hook.id === 'omc-confirm-tool') {
            assert.match(result.hookSpecificOutput.permissionDecisionReason, /pwd.*project/);
        }
    }
});

test('BashEnhanced guards working directory, bounds output, reports exit and kills timed-out commands', async t => {
    const root = fixture(t);
    const shell = createCommandSuite(root);
    t.after(() => shell.close());
    const run = (command, options = {}) => shell.call('BashEnhanced', {command, ...options}, t.signal);
    await assert.rejects(run('pwd', {working_directory: '..'}), /outside/);
    await assert.rejects(run('sleep 10'), /fixed sleep/);
    await assert.rejects(run('pwd', {timeout_ms: 0}), /positive integer/);
    assert.ok((await run('pwd')).text.includes(realpathSync(root)));
    const error = await run('exit 7');
    assert.ok(error.isError);
    assert.match(error.text, /exit code 7/);
    const output = await run('printf "%080000d" 1');
    assert.match(output.text, /earlier output omitted/);
    assert.ok(output.text.length < 66000);
    const timed = await run('exec sleep 5', {timeout_ms: 50});
    assert.ok(timed.isError);
    assert.match(timed.text, /timed out after 50ms/);
    const controller = new AbortController();
    const foreground = shell.call('BashEnhanced', {command: 'exec sleep 5'}, controller.signal);
    controller.abort();
    assert.match((await foreground).text, /cancelled/);
});

test('stdio MCP serves all five tools and allows StopTask during WaitTask', {timeout: 8000}, async t => {
    const root = fixture(t);
    writeFileSync(join(root, 'sample'), 'before');
    const config = mcp.mcpServers.omc;
    const args = config.args.map(arg => arg.replace('${COMATE_PLUGIN_ROOT}', plugin).replace('$COMATE.ENV.WORKSPACE', root));
    const child = spawn(config.command, args, {cwd: plugin, stdio: ['pipe', 'pipe', 'inherit']});
    const closed = once(child, 'close');
    t.after(() => child.kill());
    let id = 0;
    const pending = new Map();
    createInterface({input: child.stdout}).on('line', line => {
        const message = JSON.parse(line);
        pending.get(message.id)(message);
        pending.delete(message.id);
    });
    function rpc(method, params) {
        return new Promise(resolve => {
            pending.set(++id, resolve);
            child.stdin.write(JSON.stringify({jsonrpc: '2.0', id, method, params}) + '\n');
        });
    }
    const call = async (name, args) => (await rpc('tools/call', {name, arguments: args})).result;
    const init = await rpc('initialize', {protocolVersion: '2025-03-26'});
    assert.equal(init.result.protocolVersion, '2025-03-26');
    child.stdin.write('{"jsonrpc":"2.0","method":"notifications/initialized"}\n');
    assert.deepEqual((await rpc('tools/list')).result.tools.map(tool => tool.name),
        ['Read64', 'EditSafe', 'BashEnhanced', 'WaitTask', 'StopTask']);
    const page = await call('Read64', {file_path: 'sample'});
    assert.equal((await call('EditSafe', {
        file_path: 'sample', snapshot: snapshot(page.content[0].text), old_string: 'before', new_string: 'after',
    })).isError, false);
    assert.equal(readFileSync(join(root, 'sample'), 'utf8'), 'after');
    assert.ok((await call('BashEnhanced', {command: 'pwd', run_in_background: 'false'})).isError);
    assert.ok((await call('StopTask', {task_id: '1'})).isError);
    const start = async command => {
        const result = await call('BashEnhanced', {command, run_in_background: true});
        return {task_id: /task_id: (\S+)/.exec(result.content[0].text)[1]};
    };
    const short = await start('printf "finished"');
    assert.match((await call('WaitTask', short)).content[0].text, /finished/);
    const task = await start('exec sleep 20');
    assert.match((await call('WaitTask', {...task, timeout_ms: 25})).content[0].text, /still running/);
    const waiting = call('WaitTask', task);
    assert.match((await call('StopTask', task)).content[0].text, /cancelled/);
    assert.match((await waiting).content[0].text, /cancelled/);
    await start('exec sleep 20');
    child.stdin.end();
    assert.deepEqual(await closed, [0, null]);
});
