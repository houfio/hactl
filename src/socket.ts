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

export const connectWebSocket: Connect = (url, events) => {
  const socket = new WebSocket(url);
  socket.onopen = () => events.opened();
  socket.onmessage = (event) => events.received(String(event.data));
  socket.onerror = (event) =>
    events.closed(
      'message' in event && typeof event.message === 'string' ? event.message : 'connection failed'
    );
  socket.onclose = (event) =>
    events.closed(event.reason === '' ? `closed (code ${event.code})` : event.reason);
  return { send: (data) => socket.send(data), close: () => socket.close() };
};
