/** One local MCP connection owns both file snapshots and background jobs. */
import {createInterface} from 'node:readline';
import manifest from '../plugin.json' with {type: 'json'};
import {createFileSuite, tools as files} from './files/suite.mjs';
import {createCommandSuite, tools as commands} from './bash/suite.mjs';

const versions = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
const tools = [...files, ...commands];
const fileCall = createFileSuite(process.argv[2]);
const shell = createCommandSuite(process.argv[2]);
const pending = new Map();
let initialized = false;

function validate({properties, required}, args) {
    if (!args || typeof args !== 'object' || Array.isArray(args)
        || required.some(key => !Object.hasOwn(args, key))) {
        throw new Error(`Required fields: ${required.join(', ')}`);
    }
    for (const [key, value] of Object.entries(args)) {
        if (!Object.hasOwn(properties, key)) {
            throw new Error(`Unknown parameter: ${key}`);
        }
        const {type, minimum, maximum, minLength} = properties[key];
        const valid = type === 'integer'
            ? Number.isSafeInteger(value) && value >= minimum && (maximum === undefined || value <= maximum)
            : typeof value === type && (minLength === undefined || value.length >= minLength);
        if (!valid) {
            throw new Error(`Invalid parameter: ${key}`);
        }
    }
}

function send(id, payload) {
    process.stdout.write(JSON.stringify({jsonrpc: '2.0', id, ...payload}) + '\n');
}

async function handle(line) {
    let request;
    try {
        request = JSON.parse(line);
    }
    catch {
        return send(null, {error: {code: -32700, message: 'Invalid JSON'}});
    }
    const {id, method, params} = request ?? {};
    if (request?.jsonrpc !== '2.0' || typeof method !== 'string') {
        return send(null, {error: {code: -32600, message: 'Invalid request'}});
    }
    if (id === undefined) {
        if (method === 'notifications/cancelled') {
            pending.get(params?.requestId)?.abort();
        }
        return;
    }
    if (method === 'initialize') {
        initialized = true;
        return send(id, {result: {
            protocolVersion: versions.includes(params?.protocolVersion) ? params.protocolVersion : versions[0],
            capabilities: {tools: {}},
            serverInfo: {name: 'omc', version: manifest.version},
        }});
    }
    if (method === 'ping') {
        return send(id, {result: {}});
    }
    if (!initialized) {
        return send(id, {error: {code: -32002, message: 'Initialize before using tools'}});
    }
    if (method === 'tools/list') {
        return send(id, {result: {tools}});
    }
    if (method !== 'tools/call') {
        return send(id, {error: {code: -32601, message: 'Method not found'}});
    }
    const tool = tools.find(item => item.name === params?.name);
    if (!tool || pending.has(id)) {
        return send(id, {error: {code: -32602, message: 'Unknown tool or duplicate request ID'}});
    }
    const controller = new AbortController();
    pending.set(id, controller);
    try {
        validate(tool.inputSchema, params.arguments);
        const result = files.includes(tool)
            ? {text: fileCall(tool.name, params.arguments)}
            : await shell.call(tool.name, params.arguments, controller.signal);
        if (!controller.signal.aborted) {
            send(id, {result: {content: [{type: 'text', text: result.text}], isError: !!result.isError}});
        }
    }
    catch (error) {
        send(id, {result: {isError: true, content: [{type: 'text', text: error.message}]}});
    }
    finally {
        pending.delete(id);
    }
}

const input = createInterface({input: process.stdin, crlfDelay: Infinity});
// Keep reading cancellation and StopTask while another RPC is waiting.
input.on('line', handle);
input.once('close', () => {
    for (const controller of pending.values()) {
        controller.abort();
    }
    shell.close();
});
for (const signal of ['SIGTERM', 'SIGINT']) {
    process.once(signal, () => input.close());
}
process.once('exit', () => shell.close());
