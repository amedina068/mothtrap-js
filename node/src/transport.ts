import { AsyncResource } from "node:async_hooks";
import { BATCH_DELAY_MS, type Item, Transport, type TransportOptions } from "@mothtrap/core";

// The wait of the first event after a quiet time.
const FIRST_DELAY_MS = 100;

// The transport of a process: it can end.
export class NodeTransport extends Transport {
  // The handles of a send do not start in the async context of the app. With
  // --unhandled-rejections=strict, Node 22.12 gives a context that is not
  // valid to the listener, and a handle of that context stops the process.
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

  // Only a page that closes needs the light form. It holds the event in memory.
  override add({ lighten: _, ...item }: Item): boolean {
    return super.add(item);
  }

  // The count of the lost events that a log line gave.
  private told = 0;
  // True after the client closed.
  private released = false;

  // Sends the queue at the end of the process, and tells about the lost events.
  watchExit(timeoutMs: number): void {
    if (!live.size) {
      process.on("beforeExit", onBeforeExit);
      process.on("exit", onExit);
    }
    live.set(this, timeoutMs);
  }

  // The client closed. The transport stays in `live` until it sent its last batch.
  release(): void {
    this.released = true;
    if (!this.idle || !live.delete(this)) return;
    this.tellLost("the client closed");
    if (live.size) return;
    process.off("beforeExit", onBeforeExit);
    process.off("exit", onExit);
  }

  // When the last send ended.
  private sentAt = Number.NEGATIVE_INFINITY;

  // A stop of the process, for example SIGTERM, loses the queue. So the first
  // event after a quiet time goes out soon. The events that follow wait for
  // the batch, so a burst makes only one more request.
  protected override schedule(ms: number): void {
    const quiet = !this.held.length && performance.now() - this.sentAt >= BATCH_DELAY_MS;
    super.schedule(quiet ? Math.min(ms, FIRST_DELAY_MS) : ms);
  }

  protected override async run(): Promise<void> {
    await super.run();
    this.sentAt = performance.now();
    if (this.released) this.release();
  }

  // Why the transport refuses a new event now, for the option debug.
  override get refusal(): string {
    const wait = (until = 0) => Math.ceil((until - performance.now()) / 1000);
    const pause = wait(this.pausedUntil);
    if (pause > 0) return `an outage pause. It ends in ${pause} seconds`;
    const limit = wait(Math.max(this.blocked[""] ?? 0, this.blocked.event ?? 0));
    if (limit > 0) return `a rate limit of the server. It ends in ${limit} seconds`;
    return "a full queue (maxQueueSize or maxQueueBytes)";
  }

  // The last flush of a process. A batch that waits for a retry is dropped,
  // and no batch gets a retry. After the timeout, it closes the connection, so
  // that nothing keeps the process alive.
  async finish(timeoutMs: number): Promise<void> {
    let cause: string | undefined;
    this.ending = true;
    try {
      this.retryAt = 0;
      this.wake?.();
      if (!(await this.flush(timeoutMs))) {
        cause = TOO_LONG;
        this.drop();
        this.stop?.();
        // The request ends in a microtask, with no retry.
        await this.flush(100);
      }
    } finally {
      this.ending = false;
      this.tellLost("the process ended", cause);
    }
  }

  // Writes one line for the lost events that have no such line yet.
  tellLost(what: string, cause: string = this.cause): void {
    const lost = this.dropped + this.overflow + this.waiting;
    const count = lost - this.told;
    this.told = lost;
    if (count <= 0 || this.disabled) return;
    const reason =
      cause ||
      (this.held.length
        ? "the server did not answer before the end."
        : this.queue.length
          ? "the process did not wait for the send. Call await flush() before process.exit()."
          : "the log lines before this one give the cause.");
    this.tell(`${what} and the SDK did not send ${count} event${count > 1 ? "s" : ""}: ${reason}`);
  }
}

const TOO_LONG = "the last send took more time than shutdownTimeout.";

// The transports that can still send, with the time that each one has at the
// end of the process. They share one listener for each event of the process.
const live = new Map<NodeTransport, number>();

// A request and a timer of the SDK do not keep the process alive. When the
// event loop is empty, send the queue. Node emits beforeExit again after each
// flush, so the time limit is for all of them together.
function onBeforeExit(): void {
  for (const [transport, left] of live) {
    if (transport.idle) continue;
    if (left <= 0) {
      transport.tellLost("the process ended", TOO_LONG);
      continue;
    }
    const started = performance.now();
    void transport.finish(left).then(() => {
      if (live.has(transport)) live.set(transport, left - (performance.now() - started));
    });
  }
}

// The app can call process.exit() while events wait to send.
function onExit(): void {
  for (const transport of live.keys()) transport.tellLost("the process ended");
}
