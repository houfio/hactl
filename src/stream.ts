import { request as httpRequest, type IncomingMessage } from 'node:http';
import { request as httpsRequest } from 'node:https';

export interface HttpResponse {
  readonly status: number;
  /** The body as text, throwing when the connection breaks. */
  readonly body: AsyncIterable<string>;
  readonly close: () => void;
}

export type HttpStream = (
  url: string,
  headers: Readonly<Record<string, string>>,
  timeoutMs?: number
) => Promise<HttpResponse>;

/**
 * GETs `url` and streams the body. Unlike `fetch`, which gives up on a body that is silent for
 * 300 seconds, only the response headers have a time limit. Redirects are not followed.
 */
export const openHttpStream: HttpStream = (url, headers, timeoutMs = 10_000) =>
  new Promise((resolve, reject) => {
    const send = url.startsWith('https:') ? httpsRequest : httpRequest;
    const request = send(url, { headers: { ...headers }, agent: false });
    const timer = setTimeout(
      () => request.destroy(new Error(`no answer within ${timeoutMs / 1000} seconds`)),
      timeoutMs
    );
    request.on('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    request.on('response', (response: IncomingMessage) => {
      clearTimeout(timer);
      response.setEncoding('utf8');
      resolve({
        status: response.statusCode ?? 0,
        body: response,
        close: () => request.destroy()
      });
    });
    request.end();
  });
