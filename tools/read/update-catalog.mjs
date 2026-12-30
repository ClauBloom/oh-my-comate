/** @file Update only the two Read declarations in a private copy of the installed catalog. */
import {readFileSync, writeFileSync} from 'node:fs';

/** @const {string} Catalog in the temporary build. */
const TARGET = process.argv[2];

/** @const {string} Read instructions shared by both names. */
const DESCRIPTION = [
    'Read an approved local file by path. Text output is numbered from 1.',
    'Each text page is at most 64 KiB of UTF-8, including line numbers and metadata.',
    'Omit offset and limit to start at line 1. Use them to request a specific range.',
    'In <metadata>, endLine is the last line actually delivered, inclusive. A partial page also reports progress.',
    'If endColumn is present, endLine is incomplete. The next unread character is at next.column on that line.',
    'For status partial, if you need the rest, call this same tool on the same path with the exact next fields.',
    'Do not repeat the previous request. A long line may continue on the same line at next.column.',
    'For status complete or eof, next is null. The requested range is finished. eof means end of file.',
    'The input file must be at most 5 MiB. Image and spreadsheet previews use their own formats.',
    'PDF and DOCX use extracted text.',
].join('\n');

/**
 * Rewrite only the Read entry, leaving the original path parameter and tool permissions intact.
 * @param {string} line One line of the generated tool catalog.
 * @return {string} Updated declaration or the original line.
 */
function updateDeclaration(line) {
    const match = /^(\s+[12]: )(\{ "category": "read_file", "name": "read_file", .+\}),$/.exec(line);
    if (!match) {
        return line;
    }
    const tool = JSON.parse(match[2]);
    const fields = tool.input_schema.properties;
    tool.description = DESCRIPTION;
    fields.offset = {type: 'integer', minimum: 1, description: 'First line to read, one-based. Defaults to 1.'};
    fields.limit = {type: 'integer', minimum: 1, description: 'Maximum lines requested, including the first line.'};
    fields.column = {
        type: 'integer',
        minimum: 1,
        description: 'One-based Unicode scalar position on the first line. Only set from next.column.',
    };
    return match[1] + JSON.stringify(tool) + ',';
}

/** @const {string[]} Keep the rest of the catalog byte-for-byte unchanged. */
const LINES = readFileSync(TARGET, 'utf8').split('\n');

/** @const {string[]} Rewritten declarations. */
const UPDATED = LINES.map(updateDeclaration);
if (UPDATED.filter((line, index) => line !== LINES[index]).length !== 2) {
    throw new Error('Unsupported Read catalog. The installed files are unchanged.');
}
writeFileSync(TARGET, UPDATED.join('\n'));
