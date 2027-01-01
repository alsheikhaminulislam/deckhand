// A small WebSocket server (RFC 6455, text only). Used by the terminal, where one request per key press is too slow.
import { createHash } from 'node:crypto';

const MAX = 1 << 20, HIGH = 1 << 20;

/** Answers the browser's upgrade request. Returns { send, close, full, onmessage, onclose, ondrain }. */
export function acceptSocket(req, socket, head) {
  const key = req.headers['sec-websocket-key'];
  if (!key || req.headers['sec-websocket-version'] !== '13') { socket.end('HTTP/1.1 400 Bad Request\r\nconnection: close\r\n\r\n'); return null; }
  socket.write(`HTTP/1.1 101 Switching Protocols\r\nupgrade: websocket\r\nconnection: Upgrade\r\nsec-websocket-accept: ${createHash('sha1').update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64')}\r\n\r\n`);
  socket.setNoDelay(true); socket.setTimeout(0);

  const frame = (op, data) => {
    if (socket.destroyed || socket.writableEnded) return;
    const n = data.length, h = Buffer.alloc(n < 126 ? 2 : n < 65536 ? 4 : 10);
    h[0] = 0x80 | op;
    if (n < 126) h[1] = n; else if (n < 65536) { h[1] = 126; h.writeUInt16BE(n, 2); } else { h[1] = 127; h.writeBigUInt64BE(BigInt(n), 2); }
    socket.write(Buffer.concat([h, data]));
  };
  const ws = {
    onmessage: null, onclose: null, ondrain: null,
    send: (v) => frame(1, Buffer.from(JSON.stringify(v))),
    close: () => { frame(8, Buffer.from([0x03, 0xe8])); socket.end(); },
    full: () => socket.writableLength > HIGH,
  };

  let buf = Buffer.alloc(0), parts = [], size = 0, heard = Date.now();
  const read = (chunk) => {
    heard = Date.now();
    buf = buf.length ? Buffer.concat([buf, chunk]) : chunk;
    while (buf.length >= 2) {
      const op = buf[0] & 15, fin = buf[0] & 128;
      let n = buf[1] & 127, at = 2;
      if (!(buf[1] & 128)) return socket.destroy(); // browsers always mask
      if (n === 126) { if (buf.length < 4) return; n = buf.readUInt16BE(2); at = 4; }
      else if (n === 127) { if (buf.length < 10) return; n = Number(buf.readBigUInt64BE(2)); at = 10; }
      if (n + size > MAX) return socket.destroy();
      if (buf.length < at + 4 + n) return;
      const mask = buf.subarray(at, at + 4), data = Buffer.from(buf.subarray(at + 4, at + 4 + n));
      for (let i = 0; i < n; i++) data[i] ^= mask[i & 3];
      buf = buf.subarray(at + 4 + n);
      if (op === 8) return ws.close();
      if (op === 9) frame(10, data);
      if (op > 2) continue;
      parts.push(data); size += n;
      if (!fin) continue;
      const text = Buffer.concat(parts).toString('utf8'); parts = []; size = 0;
      let v; try { v = JSON.parse(text); } catch { return socket.destroy(); }
      ws.onmessage?.(v);
    }
  };
  // Keeps the line open through proxies, and notices a browser that vanished.
  const beat = setInterval(() => { if (Date.now() - heard > 70_000) socket.destroy(); else frame(9, Buffer.alloc(0)); }, 25_000);
  socket.on('data', read).on('drain', () => ws.ondrain?.()).on('error', () => {});
  socket.on('close', () => { clearInterval(beat); ws.onclose?.(); });
  if (head?.length) read(head);
  return ws;
}
