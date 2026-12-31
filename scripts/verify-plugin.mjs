/** Exercise the unmodified iDev host against an isolated plugin and workspace. */
import assert from 'node:assert/strict';
import {mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {installProjectPlugin} from './install-plugin.mjs';

const agent = process.env.COMATE_AGENT_HOME ?? join(process.env.IDEV_APP ?? '/Applications/iDev.app',
    'Contents/Resources/app/extensions/baiducomate.comate/dist/agent-daemon/comate-agent');
const load = path => import(pathToFileURL(join(agent, path)));
const sdk = await load('node_modules/@comate/agent-sdk/dist/index.js');
const {readHookSources} = await load('dist/hooks/sources.js');
const {loadHookConfig} = await load('dist/hooks/config.js');
const {createConfiguredHookPort} = await load('dist/hooks/configured-port.js');
const root = process.argv[2] ? resolve(process.argv[2]) : fileURLToPath(new URL('../', import.meta.url));
const homeDirectory = mkdtempSync(join(tmpdir(), 'omc-host-'));
const workspaceRoot = join(homeDirectory, 'sample project');
const options = {homeDirectory, workspaceRoot, workspaceRoots: [workspaceRoot]};
const signal = AbortSignal.timeout(15000);
let client;
try {
    mkdirSync(workspaceRoot);
    installProjectPlugin(root, workspaceRoot);
    const settings = await sdk.loadNodeComateMcpSettings(options);
    assert.deepEqual(settings.skipped, []);
    assert.equal(settings.servers.length, 1);
    assert.equal(settings.servers[0].exposure, 'direct');
    const sources = await readHookSources(homeDirectory, [workspaceRoot]);
    const config = await loadHookConfig({enabled: true, sources, workspaceRoot, trustedRoots: [workspaceRoot]});
    assert.deepEqual(config.diagnostics, []);
    const port = createConfiguredHookPort(config);
    async function check(toolName, expected, mcp) {
        const input = {
            event: 'PreToolUse', payload: {toolName, toolInput: {}}, mcp,
            configRevision: config.revision, nativeSessionId: 'fixture',
        };
        const plan = await port.resolve(input);
        assert.equal(plan.hooks.length, expected ? 1 : 0, toolName);
        if (expected) {
            const [hook] = plan.hooks;
            const identity = {hookId: hook.hookId, invocationId: 'fixture'};
            const result = await port.invoke(hook, {...input, identity}, signal);
            assert.equal(result.decision?.kind, expected, JSON.stringify({toolName, result}));
        }
    }
    for (const name of ['Read', 'Edit', 'Bash', 'read_file', 'edit_file', 'run_command']) {
        await check(name, 'deny');
    }
    for (const tool of ['Read64', 'EditSafe', 'BashEnhanced']) {
        await check(`mcp__omc__${tool}`, 'ask');
        await check('use_mcp_tool', 'ask', {server: 'omc', tool});
    }
    await check('mcp__other__Read');
    await check('apply_patch');
    console.log('PASS Comate PreToolUse: native deny, plugin ask, unrelated calls unaffected');

    client = sdk.createNodeComateMcpClient(options);
    await client.connect(signal);
    await client.waitForServers(['omc'], signal);
    const catalog = await sdk.readComateMcpCatalog(client, new Map());
    const names = catalog.map(tool => tool.name);
    for (const tool of ['Read64', 'EditSafe', 'BashEnhanced', 'WaitTask', 'StopTask']) {
        assert.ok(names.includes(`mcp__omc__${tool}`), JSON.stringify(names));
    }
    const invoke = async (name, args) => {
        const result = await client.callTool('omc', name, args, signal);
        assert.ok(!result.isError, JSON.stringify(result));
        return result.content[0].text;
    };
    const file_path = join(workspaceRoot, 'sample');
    writeFileSync(file_path, 'before');
    const page = await invoke('Read64', {file_path});
    const snapshot = /^snapshot: (\S+)/.exec(page)[1];
    await invoke('EditSafe', {file_path, snapshot, old_string: 'before', new_string: 'after'});
    assert.equal(readFileSync(file_path, 'utf8'), 'after');
    assert.match(await invoke('BashEnhanced', {command: 'pwd'}), /sample project/);
    console.log(`PASS Comate MCP: ${names.join(', ')}`);
}
finally {
    await client?.close();
    rmSync(homeDirectory, {recursive: true, force: true});
}
