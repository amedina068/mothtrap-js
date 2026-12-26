// The Node driver of the contract suite. It runs one scenario with the build
// of @mothtrap/node. contract/README.md of mothtrap-protocol describes what
// each scenario does. The last line on stdout is the JSON output.
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const self = fileURLToPath(import.meta.url);
const Mothtrap = await import(pathToFileURL(join(here, "../../../node/dist/index.js")).href);

const scenario = process.argv[2] ?? "";
const env = process.env;
const output = { ok: true };
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const outage = env.MOTHTRAP_OUTAGE_PAUSE_MS
  ? { outagePause: Number(env.MOTHTRAP_OUTAGE_PAUSE_MS) }
  : {};

/** Starts the SDK with the server key of the runner. */
function init(options = {}) {
  return Mothtrap.init({ key: env.MOTHTRAP_SERVER_KEY, ...outage, ...options });
}

/** Sends each message with one capture and one flush. */
async function sendEach(...texts) {
  for (const text of texts) {
    Mothtrap.captureMessage(text);
    await Mothtrap.flush(15_000);
  }
}

/** Sends a message in a request that has this user, as Passport sets it. */
function captureWithUser(user) {
  const request = { method: "GET", url: "/", headers: {}, user };
  Mothtrap.getClient().withRequest(request, () => Mothtrap.captureMessage("User check"));
}

/** Waits until the outage pause is over. */
const pauseEnd = () => sleep(outage.outagePause + 500);

async function flush() {
  // A long wait, so that the retries of the retry scenarios end.
  await Mothtrap.flush(15_000);
}

/** The line of the first source line that contains the marker. */
function lineOf(marker) {
  const lines = readFileSync(self, "utf8").split("\n");
  return lines.findIndex((line) => line.includes(marker) && !line.includes("lineOf(")) + 1;
}

function contractInner() {
  throw new Error("contract frame_names"); // marker: inner
}

function contractOuter() {
  contractInner(); // marker: outer
}

function contractFail(message) {
  throw new Error(message);
}

/** Runs the scenario in a child process that ends with an uncaught exception. */
function child(name, ...flags) {
  return new Promise((resolve) => {
    const args = [self, name, "--child", ...flags];
    const process_ = spawn(process.execPath, args, { env, stdio: "ignore" });
    process_.on("close", (code) => resolve(code));
  });
}

/**
 * Serves one request with a small model of Express: requestHandler, a JSON
 * body parser, a route that fails, and errorHandler.
 */
async function serveOneRequest(headers, body) {
  const json = (req, _res, next) => {
    let text = "";
    req.on("data", (chunk) => {
      text += chunk;
    });
    req.on("end", () => {
      req.body = text ? JSON.parse(text) : undefined;
      next();
    });
  };
  const route = () => contractFail("contract request failed");
  const stack = [Mothtrap.requestHandler(), json, route];
  const onError = Mothtrap.errorHandler();
  const server = createServer((req, res) => {
    const fail = (error) =>
      onError(error, req, res, () => {
        res.statusCode = 500;
        res.end("error");
      });
    const run = (index) => {
      try {
        stack[index]?.(req, res, (error) => (error ? fail(error) : run(index + 1)));
      } catch (error) {
        fail(error);
      }
    };
    run(0);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  await fetch(`http://127.0.0.1:${port}/checkout/77?coupon=summer`, {
    method: "POST",
    headers,
    body,
  });
  server.close();
}

const scenarios = {
  async exception_basic() {
    if (process.argv.includes("--child")) {
      init();
      setTimeout(() => contractFail("contract exception_basic"), 1);
      setInterval(() => {}, 1000);
      return "child";
    }
    // The default handler exits with code 1, as Node does.
    output.child_exit_code = await child("exception_basic");
  },
  async handled_exception() {
    init();
    try {
      contractFail("contract handled_exception");
    } catch (error) {
      Mothtrap.captureException(error);
    }
    await flush();
  },
  async frame_names() {
    init();
    try {
      contractOuter();
    } catch (error) {
      Mothtrap.captureException(error);
    }
    await flush();
    output.expect = {
      frames: [
        { function: "contractInner", line: lineOf("marker: inner") },
        { function: "contractOuter", line: lineOf("marker: outer") },
      ],
    };
  },
  async exception_chain() {
    init();
    Mothtrap.captureException(new Error("outer", { cause: new TypeError("inner") }));
    await flush();
  },
  async exception_chain_source() {
    init();
    const chains = [
      { message: "contract exception_chain_source one", sources: ["cause"] },
      { message: "contract exception_chain_source two", sources: ["cause", "cause"] },
    ];
    for (const chain of chains) {
      let error;
      chain.sources.forEach((_, index) => {
        error = new Error(`cause ${index}`, { cause: error });
      });
      Mothtrap.captureException(new Error(chain.message, { cause: error }));
    }
    await flush();
    output.expect = { chains };
  },
  async exception_group() {
    init();
    Mothtrap.captureException(
      new AggregateError([new Error("first"), new TypeError("second")], "contract group"),
    );
    await flush();
  },
  async debug_ids() {
    init();
    const { pay } = await import("./debug/pay.mjs");
    await import("./debug/other.mjs");
    try {
      pay();
    } catch (error) {
      Mothtrap.captureException(error);
    }
    await flush();
    const debug_id = "85314830-023f-5cf1-a267-535f4e37bb17";
    output.expect = { debug_ids: [{ file: join("debug", "pay.mjs"), debug_id }] };
  },
  async message_template() {
    init();
    Mothtrap.captureMessage("Order {order} failed", "error", { params: { order: 42 } });
    await flush();
  },
  async log_levels() {
    init();
    for (const level of ["debug", "info", "warning", "error", "critical", "fatal"]) {
      Mothtrap.captureMessage(`A ${level} message`, level);
    }
    await flush();
  },
  async release_environment() {
    // init reads MOTHTRAP_RELEASE and MOTHTRAP_ENVIRONMENT.
    init();
    Mothtrap.captureMessage("Release check");
    await flush();
  },
  async user_default() {
    init();
    // The SDK finds this user by itself, so it sends only the id.
    captureWithUser({ id: 42, email: "ana@example.com", name: "Ana" });
    await flush();
  },
  async user_opt_in() {
    init({ sendUserEmail: true });
    captureWithUser({ id: 42, email: "ana@example.com", name: "Ana" });
    await flush();
  },
  async request_allow_list() {
    init();
    await serveOneRequest(requestHeaders("request_allow_list"), '{"name":"Ana"}');
    await flush();
  },
  async pii_server_scrub() {
    init({ requestBody: "always" });
    await serveOneRequest(requestHeaders("pii_server_scrub"), requestBodyWithSecret());
    await flush();
  },
  async breadcrumbs_context() {
    init();
    Mothtrap.addBreadcrumb({ message: "first step", category: "app" });
    await new Promise((resolve) => setTimeout(resolve, 2));
    Mothtrap.addBreadcrumb({ message: "second step", category: "app" });
    Mothtrap.setTag("contract", "yes");
    Mothtrap.setContext("order", { id: 7 });
    Mothtrap.captureMessage("Breadcrumbs check");
    await flush();
  },
  async fingerprint_override() {
    init();
    Mothtrap.setFingerprint(["contract-group"]);
    Mothtrap.captureException(new Error("first"));
    Mothtrap.captureException(new TypeError("second"));
    await flush();
  },
  async dedupe() {
    init();
    let last;
    for (let n = 0; n < 10; n++) {
      try {
        contractFail("contract dedupe");
      } catch (error) {
        Mothtrap.captureException(error);
        last = error;
      }
    }
    Mothtrap.captureException(last);
    await flush();
  },
  async batching() {
    init();
    for (const n of [1, 2, 3]) Mothtrap.captureMessage(`Item ${n}`);
    await flush();
  },
  async gzip() {
    init();
    Mothtrap.setExtra("text", "x".repeat(1000));
    Mothtrap.setExtra("more", "y".repeat(1000));
    Mothtrap.captureMessage("Large");
    await flush();
  },
  async idempotent_retry() {
    init();
    Mothtrap.captureMessage("Retry me");
    await flush();
  },
  async retry_5xx() {
    init();
    Mothtrap.captureMessage("Retry me");
    await flush();
  },
  async retry_after() {
    init();
    Mothtrap.captureMessage("Retry me later");
    await flush();
  },
  async retry_limit() {
    init();
    Mothtrap.captureMessage("Never accepted");
    await flush();
  },
  async rate_limit() {
    init();
    for (const n of [1, 2, 3, 4]) {
      Mothtrap.captureMessage(`Limited ${n}`);
      // The 429 asks for a wait of many seconds. The driver does not wait for
      // the retry: the process ends first, and the retry timer does not keep
      // it alive.
      await Mothtrap.flush(1000);
    }
  },
  async unsupported_type() {
    init();
    for (const n of [1, 2]) {
      Mothtrap.captureMessage(`Unsupported ${n}`);
      await flush();
    }
  },
  async unsupported_type_legacy_header() {
    init();
    for (const n of [1, 2]) {
      Mothtrap.captureMessage(`Unsupported ${n}`);
      await flush();
    }
  },
  async protocol_header() {
    init();
    Mothtrap.captureMessage("Protocol check");
    await flush();
  },
  async invalid_key() {
    let errors = 0;
    const error = console.error;
    console.error = (...args) => {
      if (String(args[0]).startsWith("[mothtrap]")) errors++;
    };
    init({ key: env.MOTHTRAP_DISABLED_SERVER_KEY });
    for (const n of [1, 2, 3]) {
      Mothtrap.captureMessage(`Disabled ${n}`);
      await flush();
    }
    console.error = error;
    output.sdk_errors = errors;
  },
  async too_large() {
    init();
    for (const n of [1, 2, 3, 4]) {
      Mothtrap.withScope(() => {
        Mothtrap.setExtra("a", "a".repeat(1000));
        Mothtrap.setExtra("b", "b".repeat(1000));
        Mothtrap.setExtra("c", "c".repeat(1000));
        Mothtrap.captureMessage(`Large ${n}`);
      });
    }
    await flush();
  },
  async payload_budget() {
    init();
    let deep = "leaf";
    for (let n = 0; n < 20; n++) deep = { [`level${n}`]: deep };
    const wide = {};
    for (let n = 0; n < 2000; n++) wide[`key${n}`] = "v".repeat(2000);
    Mothtrap.setExtra("deep", deep);
    Mothtrap.setExtra("wide", wide);
    Mothtrap.setExtra("long", "x".repeat(1_000_000));
    Mothtrap.setExtra(
      "list",
      Array.from({ length: 10_000 }, (_, n) => n),
    );
    Mothtrap.captureMessage("Budget");
    await flush();
  },
  async sdk_never_throws() {
    const timeout = 1000;
    const cases = [];
    const error = console.error;
    console.error = () => {};
    for (const [name, url] of [
      ["down", env.MOTHTRAP_DOWN_URL],
      ["slow", env.MOTHTRAP_URL],
      ["html", env.MOTHTRAP_URL],
    ]) {
      const start = Date.now();
      let ok = true;
      try {
        const client = init({ url, timeout, globalHandlers: false });
        client.captureMessage(`Never throws ${name}`);
        await client.flush(timeout);
        // close stops the retries, so a retry of one case does not take the
        // fault of the next case.
        await Mothtrap.close(0);
      } catch {
        ok = false;
      }
      cases.push({ name, ms: Date.now() - start, ok });
    }
    console.error = error;
    output.timeout_ms = timeout;
    output.cases = cases;
  },
  async queue_job() {
    init();
    const job = (name, work) =>
      Mothtrap.withScope(async () => {
        Mothtrap.setTransaction(name);
        Mothtrap.setContext("job", { name, queue: "default" });
        try {
          await work();
        } catch (error) {
          Mothtrap.captureException(error, { mechanism: { type: "queue.job", handled: false } });
        }
      });
    await job("FirstJob", async () => {
      Mothtrap.addBreadcrumb({ message: "first-job-crumb", category: "queue.job" });
      contractFail("FirstJob failed");
    });
    await job("SecondJob", async () => contractFail("SecondJob failed"));
    await flush();
  },
  async log_no_double() {
    init();
    try {
      contractFail("contract log_no_double");
    } catch (error) {
      // The error handler of the app reports the error. Then its logger
      // reports the same error object. The SDK sends it one time.
      Mothtrap.captureException(error, {
        mechanism: { type: "app.error_handler", handled: false },
      });
      Mothtrap.captureException(error);
    }
    await flush();
  },
  // The outage scenarios (PROTOCOL.md, section 7, "The outage pause").
  async outage_pause() {
    init();
    await sendEach("outage first");
    const started = performance.now();
    await sendEach("outage paused 1", "outage paused 2", "outage paused 3");
    output.paused_ms = Math.round(performance.now() - started);
  },
  async outage_probe() {
    init();
    await sendEach("outage first");
    await pauseEnd();
    await sendEach("outage probe", "outage paused 1", "outage paused 2");
  },
  async outage_recovery() {
    init();
    await sendEach("outage first", "outage paused 1");
    await pauseEnd();
    await sendEach("outage back 1", "outage back 2", "outage back 3");
  },
  async outage_foreign_refusal() {
    init();
    await sendEach("outage first", "outage paused 1");
    await pauseEnd();
    await sendEach("outage probe", "outage paused 2");
    await pauseEnd();
    await sendEach("outage back");
  },
  async outage_queue() {
    init();
    Mothtrap.captureMessage("outage first");
    const first = Mothtrap.flush(15_000);
    await sleep(200);
    for (const n of [1, 2, 3]) Mothtrap.captureMessage(`outage waiting ${n}`);
    await first;
    await pauseEnd();
    await sendEach("outage back");
  },
};

/** The parent prints the exit code of the child, with the SDK and with no SDK. */
function crash(name, fault) {
  return async () => {
    if (!process.argv.includes("--child")) {
      output.native_exit_code = await child(name, "--native");
      output.child_exit_code = await child(name);
      return;
    }
    if (!process.argv.includes("--native")) init();
    setTimeout(fault, 1);
    await sleep(10_000);
  };
}
scenarios.uncaught_exit_flush = crash("uncaught_exit_flush", () =>
  contractFail("contract uncaught_exit_flush"),
);
scenarios.unhandled_rejection = crash("unhandled_rejection", () =>
  Promise.reject(new Error("contract unhandled_rejection")),
);
scenarios.queue_overflow = async () => {
  init({ maxQueueSize: 5 });
  Mothtrap.captureMessage("queue 0");
  void Mothtrap.flush(15_000);
  await sleep(200);
  const started = performance.now();
  for (let n = 1; n < 30; n++) Mothtrap.captureMessage(`queue ${n}`);
  output.capture_ms = performance.now() - started;
  output.queue_size = 5;
  output.captured = 30;
  await flush();
};

// The steps are the same. Only the answers of the server are different.
scenarios.outage_proxy_error = scenarios.outage_pause;
scenarios.outage_html_answer = scenarios.outage_recovery;
scenarios.outage_redirect = scenarios.outage_recovery;
scenarios.outage_key_refused = scenarios.outage_recovery;
scenarios.outage_large_answer = scenarios.outage_recovery;
scenarios.outage_retry_after = scenarios.outage_recovery;

// The secrets of the PII scenarios are here, far from the frames of the
// request, so that the source lines of the frames do not show them.

function requestHeaders(name) {
  const secrets = {
    Authorization: "Bearer secret-auth-token",
    Cookie: "session=session-secret-cookie",
    "Content-Type": "application/json",
  };
  if (name === "pii_server_scrub") return secrets;
  return { ...secrets, "X-Custom": "custom", Accept: "text/html", "User-Agent": "contract" };
}

function requestBodyWithSecret() {
  return JSON.stringify({ email: "ana@example.com", password: "hunter2-secret" });
}

const run = scenarios[scenario];
if (!run) {
  process.stderr.write(`Unknown scenario: ${scenario}\n`);
  process.exit(2);
}
if ((await run()) !== "child") {
  await Mothtrap.close(0);
  console.log(JSON.stringify(output));
}
