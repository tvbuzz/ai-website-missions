// multipart/form-data, written and read by hand.
//
// Node has FormData, but it picks its own boundary and hides the bytes. The
// publisher wants both in the open: the dry run prints exactly what would be
// sent, and the local fake reads exactly what was sent.

const CRLF = '\r\n';

function headerSafe(value) {
  if (/["\r\n]/.test(value)) throw new Error(`Part name ${JSON.stringify(value)} cannot be sent in a form`);
  return value;
}

// parts: [{ name, filename?, contentType?, body: string | Uint8Array }]
export function encodeMultipart(parts, boundary) {
  const chunks = [];
  for (const part of parts) {
    let head = `--${boundary}${CRLF}Content-Disposition: form-data; name="${headerSafe(part.name)}"`;
    if (part.filename !== undefined) head += `; filename="${headerSafe(part.filename)}"`;
    head += CRLF;
    if (part.contentType) head += `Content-Type: ${part.contentType}${CRLF}`;
    chunks.push(Buffer.from(head + CRLF, 'utf8'), Buffer.from(part.body), Buffer.from(CRLF, 'utf8'));
  }
  chunks.push(Buffer.from(`--${boundary}--${CRLF}`, 'utf8'));
  return {
    contentType: `multipart/form-data; boundary=${boundary}`,
    body: Buffer.concat(chunks),
  };
}

export function decodeMultipart(body, contentTypeHeader) {
  const match = /^multipart\/form-data;\s*boundary=(?:"([^"]+)"|([^;\s]+))/i.exec(contentTypeHeader ?? '');
  if (!match) throw new Error('Not multipart/form-data, or no boundary');
  const boundary = match[1] ?? match[2];
  const delimiter = Buffer.from(`--${boundary}`);
  const buffer = Buffer.from(body);
  const parts = [];
  let at = buffer.indexOf(delimiter);
  if (at === -1) throw new Error('The boundary never appears in the body');
  for (;;) {
    at += delimiter.length;
    if (buffer.subarray(at, at + 2).toString() === '--') break;
    if (buffer.subarray(at, at + 2).toString() !== CRLF) throw new Error('Malformed boundary line');
    at += 2;
    const headEnd = buffer.indexOf(CRLF + CRLF, at);
    if (headEnd === -1) throw new Error('A part has no end of headers');
    const headers = {};
    for (const line of buffer.subarray(at, headEnd).toString('utf8').split(CRLF)) {
      const colon = line.indexOf(':');
      if (colon === -1) throw new Error('Malformed part header');
      headers[line.slice(0, colon).trim().toLowerCase()] = line.slice(colon + 1).trim();
    }
    const next = buffer.indexOf(Buffer.from(CRLF + `--${boundary}`), headEnd + 4);
    if (next === -1) throw new Error('A part is not closed');
    const disposition = headers['content-disposition'] ?? '';
    const name = /(?:^|;\s*)name="([^"]*)"/.exec(disposition)?.[1];
    if (!/^form-data\b/.test(disposition) || name === undefined) throw new Error('A part has no form-data name');
    parts.push({
      name,
      filename: /;\s*filename="([^"]*)"/.exec(disposition)?.[1],
      contentType: headers['content-type'],
      body: buffer.subarray(headEnd + 4, next),
    });
    at = next + 2;
  }
  return parts;
}
