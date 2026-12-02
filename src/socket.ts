import { subscribe, unsubscribe } from 'node:diagnostics_channel';
import { causeMessage } from './cause.ts';

/** Events of one socket; `closed` may fire more than once and only the first counts. */
export interface SocketEvents {
  readonly opened: () => void;
  readonly received: (data: string) => void;
  readonly closed: (reason: string) => void;
}

export interface Socket {
  readonly send: (data: string) => void;
  readonly close: () => void;
}

export type Connect = (url: string, events: SocketEvents) => Socket;

interface Diagnostic {
  readonly request: { readonly origin: unknown; readonly path: string };
  readonly error?: unknown;
  readonly response?: { readonly statusCode: number };
}

/**
 * Node's WebSocket reports every failed handshake with an empty message, so the cause is taken from
 * the diagnostics channels of its HTTP client. Returns the function that stops watching.
 */
function watchHandshake(url: string, failed: (cause: string) => void): () => void {
  const target = new URL(url.replace(/^ws/, 'http')).href;
  const listen = (message: unknown) => {
    const { request, error, response } = message as Diagnostic;
    if (new URL(request.path, String(request.origin)).href !== target) {
      return;
    }
    // Over TLS, undici aborts its own request after a refused upgrade, which would hide the status.
    if (error instanceof Error && error.name === 'AbortError') {
      return;
    }
    failed(response === undefined ? causeMessage(error) : `HTTP ${response.statusCode}`);
  };
  const channels = ['undici:request:error', 'undici:request:headers'];
  channels.forEach((channel) => subscribe(channel, listen));
  return () => channels.forEach((channel) => unsubscribe(channel, listen));
}

export const connectWebSocket: Connect = (url, events) => {
  let cause: string | undefined;
  const unwatch = watchHandshake(url, (message) => (cause = message));
  const socket = new WebSocket(url);
  socket.onopen = () => {
    unwatch();
    events.opened();
  };
  socket.onmessage = (event) => events.received(String(event.data));
  socket.onerror = () => events.closed(cause ?? 'connection failed');
  socket.onclose = (event) => {
    unwatch();
    events.closed(event.reason === '' ? `closed (code ${event.code})` : event.reason);
  };
  return { send: (data) => socket.send(data), close: () => socket.close() };
};
