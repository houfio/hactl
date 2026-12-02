import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createServer as createTcpServer, type AddressInfo, type Server } from 'node:net';
import { test } from 'node:test';
import { connectWebSocket } from '../src/socket.ts';

const listen = (server: Server) =>
  new Promise<number>((resolve) =>
    server.listen(0, '127.0.0.1', () => resolve((server.address() as AddressInfo).port))
  );

const reason = (url: string) =>
  new Promise<string>((closed) => {
    connectWebSocket(url, { opened: () => undefined, received: () => undefined, closed });
  });

test('a refused connection reports the network error', async () => {
  const server = createTcpServer();
  const port = await listen(server);
  await new Promise((resolve) => server.close(resolve));
  assert.equal(
    await reason(`ws://127.0.0.1:${port}/api/websocket`),
    `connect ECONNREFUSED 127.0.0.1:${port}`
  );
});

test('a refused upgrade reports the HTTP status', async () => {
  const server = createServer((_request, response) => {
    response.statusCode = 502;
    response.end();
  });
  const port = await listen(server);
  try {
    assert.equal(await reason(`ws://127.0.0.1:${port}/api/websocket`), 'HTTP 502');
  } finally {
    server.close();
  }
});
