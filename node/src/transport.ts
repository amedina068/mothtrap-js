import { Transport } from "@mothtrap/core";

/** The transport of a process: it can end. */
export class NodeTransport extends Transport {
  /**
   * The last flush of a process. A batch that waits for a retry is dropped,
   * and no batch gets a retry. After the timeout, it closes the connection, so
   * that nothing keeps the process alive.
   */
  async finish(timeoutMs: number): Promise<void> {
    this.ending = true;
    this.retryAt = 0;
    this.wake?.();
    if (!(await this.flush(timeoutMs))) {
      this.drop();
      this.stop?.();
      // The request ends in a microtask, with no retry.
      await this.flush(100);
    }
    this.ending = false;
  }
}
