import {createHash, randomUUID} from 'node:crypto';
import {renderReadPage} from '../read/read-page.js';
import {MAX_FILE_BYTES, publish, readDocument, workspacePaths} from './workspace.mjs';

const pathSchema = {type: 'string', minLength: 1, description: 'Existing UTF-8 file inside this workspace.'};
const cursor = {type: 'integer', minimum: 1};
const snapshot = {type: 'string', description: 'Snapshot ID returned by Read64 or EditSafe for this file.'};

export const tools = [
    {
        name: 'Read64',
        description: 'Read numbered UTF-8 text, up to 64 KiB per page. Keep the snapshot ID for EditSafe. '
            + 'To continue, send the same file_path, snapshot and all fields of metadata.next.',
        inputSchema: {
            type: 'object',
            properties: {file_path: pathSchema, offset: cursor, column: cursor, limit: cursor, snapshot},
            required: ['file_path'],
            additionalProperties: false,
        },
        annotations: {readOnlyHint: true, openWorldHint: false},
    },
    {
        name: 'EditSafe',
        description: 'Atomically replace literal old_string with new_string (empty deletes) in a file read by '
            + 'Read64. Omit line numbers. Match must be unique unless replace_all is true. '
            + 'To undo the last edit use its returned snapshot and undo:true instead of strings.',
        inputSchema: {
            type: 'object',
            properties: {
                file_path: pathSchema,
                snapshot,
                old_string: {type: 'string', minLength: 1},
                new_string: {type: 'string'},
                replace_all: {type: 'boolean'},
                undo: {type: 'boolean'},
            },
            required: ['file_path', 'snapshot'],
            additionalProperties: false,
        },
        annotations: {readOnlyHint: false, destructiveHint: true, openWorldHint: false},
    },
];

function replace(text, {old_string: old, new_string: value, replace_all: all}) {
    if (typeof old !== 'string' || !old || typeof value !== 'string'
        || !old.isWellFormed() || !value.isWellFormed() || value.includes('\0')) {
        throw new Error('Supply non-empty old_string and UTF-8 new_string (empty deletes).');
    }
    if (old === value) {
        throw new Error('No change requested.');
    }
    let count = 0;
    for (let i = text.indexOf(old); i !== -1; i = text.indexOf(old, i + old.length)) {
        if (++count > 1 && !all) {
            throw new Error('Multiple matches. Provide more context or set replace_all:true.');
        }
    }
    if (!count) {
        throw new Error('old_string not found. Use exact text without line numbers.');
    }
    // Bound growth before allocating a potentially much larger replace_all result.
    const size = Buffer.byteLength(text) + count * (Buffer.byteLength(value) - Buffer.byteLength(old));
    if (size > MAX_FILE_BYTES) {
        throw new Error('Edit would exceed 5 MiB.');
    }
    return {text: text.replaceAll(old, () => value), count};
}

const digest = text => createHash('sha256').update(text).digest('hex');

/** Each stdio connection owns its read receipts and a single, in-memory undo. */
export function createFileSuite(root) {
    const resolveFile = workspacePaths(root);
    const receipts = new Map();
    let undo;
    function remember(path, text) {
        const id = randomUUID();
        receipts.set(id, {path, digest: digest(text)});
        if (receipts.size > 128) {
            receipts.delete(receipts.keys().next().value);
        }
        return id;
    }

    return (name, args) => {
        const tool = tools.find(entry => entry.name === name);
        if (!tool || !args || typeof args !== 'object' || Array.isArray(args)
            || Object.keys(args).some(key => !Object.hasOwn(tool.inputSchema.properties, key))) {
            throw new Error('Unknown file tool or invalid arguments.');
        }
        const path = resolveFile(args.file_path);
        const receipt = receipts.get(args.snapshot);
        if ((name === 'EditSafe' || args.snapshot !== undefined) && receipt?.path !== path) {
            throw new Error('Missing or expired snapshot for this file. Run Read64 first.');
        }
        const before = readDocument(path);
        if (receipt && receipt.digest !== digest(before.text)) {
            throw new Error('File changed since the snapshot. Run Read64 again.');
        }
        if (name === 'Read64') {
            const page = renderReadPage(before.text, args);
            if (page.error) {
                throw new Error(page.error);
            }
            if (page.metadata.status === 'eof' && before.text) {
                return page.output;
            }
            const id = args.snapshot ?? remember(path, before.text);
            return `snapshot: ${id}\n${page.output}`;
        }

        for (const flag of ['replace_all', 'undo']) {
            if (args[flag] !== undefined && typeof args[flag] !== 'boolean') {
                throw new Error(`${flag} must be boolean.`);
            }
        }
        if (args.undo && (undo?.id !== args.snapshot || args.old_string !== undefined
            || args.new_string !== undefined || args.replace_all !== undefined)) {
            throw new Error('Undo requires only file_path, the last edit snapshot, and undo:true.');
        }
        const next = args.undo ? {text: undo.text} : replace(before.text, args);
        publish(path, before, next.text);
        for (const [id, item] of receipts) {
            if (item.path === path) {
                receipts.delete(id);
            }
        }
        const id = remember(path, next.text);
        undo = args.undo ? undefined : {id, text: before.text};
        return `snapshot: ${id}\n` + (args.undo ? 'Edit undone.' : `Replaced ${next.count} match(es).`);
    };
}
