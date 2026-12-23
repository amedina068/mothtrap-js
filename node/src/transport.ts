import { AsyncResource } from "node:async_hooks";
import { Transport, type TransportOptions } from "@mothtrap/core";

/** The transport of a process: it can end. */
export class NodeTransport extends Transport {
  /**
   * The handles of a send do not start in the async context of the app. With
   * --unhandled-rejections=strict, Node 22.12 gives a context that is not
   * valid to the listener, and a handle of that context stops the process.
   */
  constructor(options: TransportOptions) {
    const { send, compress } = options;
    const context = new AsyncResource("MothtrapSend");
    super({
      ...options,
      send: (...request) => context.runInAsyncScope(send, undefined, ...request),
      ...(compress
        ? { compress: (body: string) => context.runInAsyncScope(compress, undefined, body) }
        : {}),
    });
  }

  /**
   * The last flush of a process. A batch that waits for a retry is dropped,
   * and no batch gets a retry. After the timeout, it closes the connection, so
   * that nothing keeps the process alive.
   */
  async finish(timeoutMs: number): Promise<void> {
    const before = this.dropped;
    this.ending = true;
    try {
      this.retryAt = 0;
      this.wake?.();
      if (!(await this.flush(timeoutMs))) {
        this.drop();
        this.stop?.();
        // The request ends in a microtask, with no retry.
        await this.flush(100);
      }
    } finally {
      this.ending = false;
      this.tellLost(this.dropped - before);
    }
  }

  /** Writes one line for the events that the process did not send. */
  tellLost(count: number): void {
    if (count <= 0 || this.disabled) return;
    const cause = this.cause || "Await flush() before process.exit().";
    this.tell(
      `the process ended and the SDK did not send ${count === 1 ? "1 event" : `${count} events`}: ${cause}`,
    );
  }
}
