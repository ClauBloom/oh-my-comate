/** @file Render one bounded page for the existing Comate Read handler. */

/** @const {number} Budget for one text result, independent of the SDK preview threshold. */
const MAX_BYTES = 64 * 1024;

/** @const {TextEncoder} Copies whole Unicode scalars into the remaining UTF-8 budget. */
const ENCODER = new TextEncoder();

/**
 * Find the UTF-16 index of a one-based Unicode scalar column.
 * @param {string} line Original line without its terminator.
 * @param {number} column One-based position returned by a previous page.
 * @return {number} String index or -1 when outside the line.
 */
function columnIndex(line, column) {
    if (column === 1) {
        return 0;
    }
    let index = 0;
    let position = 1;
    for (const character of line) {
        if (position === column) {
            return index;
        }
        index += character.length;
        position++;
    }
    return -1;
}

/**
 * Format the model-visible page and expose the same cursor to the SDK.
 * @param {string} body Numbered text.
 * @param {Object} metadata Actual coverage and continuation.
 * @return {Object} Text and structured result details.
 */
function page(body, metadata) {
    // Include the progress text in both the size calculation and the actual tool result.
    const details = {...metadata};
    if (details.status === 'partial') {
        details.progress = '已读至第 ' + details.endLine + ' 行';
        if (details.endColumn !== undefined) {
            details.progress += '第 ' + details.endColumn + ' 列（该行未读完）';
        }
    }
    const output = '<file>\n' + body + '\n</file>\n<metadata>' + JSON.stringify(details) + '</metadata>';
    return {output, metadata: details};
}

/**
 * Read one page. Keep complete lines whenever possible. Only split a line that
 * cannot fit on a page by itself. The cursor always points to the first unread scalar.
 * @param {string} content Text already read through Comate's approved filesystem.
 * @param {Object} input Normalized file parameters.
 * @param {number} [input.offset] One-based line.
 * @param {number} [input.limit] Maximum number of lines in the requested range.
 * @param {number} [input.column] One-based scalar position on the first line.
 * @return {Object} A page and metadata, or an actionable input error.
 */
export function renderReadPage(content, input) {
    const {offset = 1, limit, column = 1} = input;
    for (const [key, value] of Object.entries({offset, limit, column})) {
        if (value !== undefined && (!Number.isSafeInteger(value) || value < 1)) {
            return {error: key + ' must be a positive integer (one-based).'};
        }
    }

    // Retain the original terminator between adjacent lines, including mixed LF and CRLF.
    const lines = content.split('\n');
    if (lines.at(-1) === '') {
        lines.pop();
    }
    const totalLines = lines.length;
    if (offset > totalLines) {
        return page('', {status: 'eof', startLine: null, endLine: null, totalLines, eof: true, next: null});
    }
    const end = limit === undefined ? totalLines : Math.min(totalLines, offset - 1 + limit);
    const rows = [];
    let bytes = 0;
    let separator = '';
    for (let number = offset; number <= end; number++) {
        const raw = lines[number - 1];
        const crlf = raw.endsWith('\r') && (number < totalLines || content.endsWith('\n'));
        const line = crlf ? raw.slice(0, -1) : raw;
        const index = number === offset ? columnIndex(line, column) : 0;
        if (index < 0) {
            return {error: 'Invalid continuation column. Read again from the start of line ' + offset + '.'};
        }
        const prefix = separator + String(number).padStart(6, ' ') + '→';
        const text = line.slice(index);
        const size = Buffer.byteLength(prefix) + Buffer.byteLength(text);
        if (rows.length && bytes + size > MAX_BYTES) {
            break;
        }
        rows.push({prefix, text, size});
        bytes += size;
        if (bytes >= MAX_BYTES) {
            break;
        }
        separator = crlf ? '\r\n' : '\n';
    }

    // Give line numbers, wrappers and the exact JSON footer the same budget as the text.
    while (rows.length) {
        const endLine = offset + rows.length - 1;
        const next = endLine < end ? {offset: endLine + 1} : null;
        if (next && limit !== undefined) {
            next.limit = end - endLine;
        }
        const metadata = {
            status: next ? 'partial' : 'complete',
            startLine: offset,
            startColumn: column,
            endLine,
            totalLines,
            eof: endLine === totalLines,
            next,
        };
        if (bytes + Buffer.byteLength(page('', metadata).output) <= MAX_BYTES) {
            return page(rows.map(row => row.prefix + row.text).join(''), metadata);
        }
        if (rows.length === 1) {
            break;
        }
        bytes -= rows.pop().size;
    }

    // Reserve enough space even if the column numbers use every safe integer digit.
    const {prefix, text} = rows[0];
    const next = {offset, column: Number.MAX_SAFE_INTEGER};
    if (limit !== undefined) {
        next.limit = end - offset + 1;
    }
    const metadata = {
        status: 'partial',
        startLine: offset,
        startColumn: column,
        endLine: offset,
        endColumn: Number.MAX_SAFE_INTEGER,
        totalLines,
        eof: false,
        next,
    };
    const remaining = MAX_BYTES - Buffer.byteLength(page(prefix, metadata).output);
    const {read} = ENCODER.encodeInto(text, new Uint8Array(remaining));
    const fragment = text.slice(0, read);
    next.column = column + Array.from(fragment).length;
    metadata.endColumn = next.column - 1;
    return page(prefix + fragment, metadata);
}
