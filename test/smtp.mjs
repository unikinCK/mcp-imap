import { createServer } from 'node:net';

/** A small SMTP server on a free local port that accepts everything and hands over what arrives. */
export async function recordingSmtp(received) {
  const server = createServer((socket) => {
    let data = false;
    let buffer = '';
    let from = '';
    socket.setEncoding('latin1');
    socket.on('error', () => {});
    socket.write('220 test\r\n');
    socket.on('data', (chunk) => {
      buffer += chunk;
      for (let end; (end = buffer.indexOf(data ? '\r\n.\r\n' : '\r\n')) >= 0; ) {
        const line = buffer.slice(0, end);
        buffer = buffer.slice(end + (data ? 5 : 2));
        if (data) received(Buffer.from(`${line}\r\n`.replace(/^\.\./gm, '.'), 'latin1'), from);
        from = (!data && /^MAIL FROM:<([^>]*)>/i.exec(line)?.[1]) || from;
        data = !data && /^DATA/i.test(line);
        socket.write(data ? '354 go\r\n' : '250 ok\r\n');
      }
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return server;
}
