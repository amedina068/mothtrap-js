// The app code of the browser contract driver. The driver calls
// runScenario(name, env) through Playwright. Each scenario returns an object
// that the driver prints as JSON.
/* global Mothtrap */

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function start(env, options = {}) {
  return Mothtrap.init({
    url: env.url,
    key: env.browserKey,
    release: env.release,
    environment: env.environment,
    ...(env.outagePause ? { outagePause: env.outagePause } : {}),
    ...options,
  });
}

/** Sends each message with one capture and one flush. */
async function sendEach(...texts) {
  for (const text of texts) {
    Mothtrap.captureMessage(text);
    await Mothtrap.flush(15_000);
  }
}

/** Waits until the outage pause is over. */
const pauseEnd = (env) => sleep(env.outagePause + 500);

function throwError(message) {
  throw new Error(message);
}

function makeError(message) {
  try {
    throwError(message);
  } catch (error) {
    return error;
  }
}

// frame_names: the lines with the markers are the expected lines.
function innerFunction() {
  throw new Error("contract frame_names"); // MARK_INNER
}

function outerFunction() {
  innerFunction(); // MARK_OUTER
}

async function lineOf(marker) {
  const source = await (await fetch("/app.js")).text();
  return source.split("\n").findIndex((line) => line.includes(`// ${marker}`)) + 1;
}

function unhandled(fn) {
  setTimeout(fn, 0);
}

const scenarios = {
  async exception_basic(env) {
    start(env);
    unhandled(() => throwError("contract exception_basic"));
    await sleep(50);
    await Mothtrap.flush(5000);
  },

  async handled_exception(env) {
    start(env);
    try {
      throwError("contract handled_exception");
    } catch (error) {
      Mothtrap.captureException(error);
    }
    await Mothtrap.flush(5000);
  },

  async frame_names(env) {
    start(env);
    try {
      outerFunction();
    } catch (error) {
      Mothtrap.captureException(error);
    }
    await Mothtrap.flush(5000);
    return {
      expect: {
        frames: [
          { function: "innerFunction", line: await lineOf("MARK_INNER") },
          { function: "outerFunction", line: await lineOf("MARK_OUTER") },
        ],
      },
    };
  },

  async exception_chain(env) {
    start(env);
    unhandled(() => {
      throw new Error("contract outer", { cause: new TypeError("contract inner") });
    });
    await sleep(50);
    await Mothtrap.flush(5000);
  },

  async exception_chain_source(env) {
    start(env);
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
    await Mothtrap.flush(5000);
    return { expect: { chains } };
  },

  async exception_group(env) {
    start(env);
    unhandled(() => {
      throw new AggregateError([new Error("first"), new TypeError("second")], "contract group");
    });
    await sleep(50);
    await Mothtrap.flush(5000);
  },

  async debug_ids(env) {
    start(env);
    const { pay } = await import("/debug/pay.js");
    await import("/debug/other.js");
    setTimeout(pay, 0);
    await sleep(50);
    await Mothtrap.flush(5000);
    const debug_id = "85314830-023f-5cf1-a267-535f4e37bb17";
    return { expect: { debug_ids: [{ file: "/debug/pay.js", debug_id }] } };
  },

  async message_template(env) {
    start(env);
    Mothtrap.captureMessage("Order {order} failed", "error", { params: { order: 42 } });
    await Mothtrap.flush(5000);
  },

  async log_levels(env) {
    start(env);
    for (const level of ["debug", "info", "warning", "error", "critical", "fatal"]) {
      Mothtrap.captureMessage(`A ${level} message`, level);
    }
    await Mothtrap.flush(5000);
  },

  async release_environment(env) {
    start(env);
    Mothtrap.captureMessage("Release check");
    await Mothtrap.flush(5000);
  },

  async user_default(env) {
    // The scenario is older than the default of sendUserIp, and it does not permit the address.
    start(env, { sendUserIp: false });
    // A record of a class is no decision about each field, so the SDK sends only its id.
    class Account {
      constructor() {
        Object.assign(this, { id: 42, email: "ana@example.com", name: "Ana" });
      }
    }
    Mothtrap.setUser(new Account());
    Mothtrap.captureMessage("User check");
    await Mothtrap.flush(5000);
  },

  async user_opt_in(env) {
    start(env);
    Mothtrap.setUser({ id: 42, email: "ana@example.com" });
    Mothtrap.captureMessage("User check");
    await Mothtrap.flush(5000);
  },

  async breadcrumbs_context(env) {
    start(env);
    Mothtrap.addBreadcrumb({ message: "first step", category: "checkout" });
    document.getElementById("pay").click();
    Mothtrap.setTag("contract", "yes");
    Mothtrap.setContext("order", { id: 7 });
    Mothtrap.captureException(makeError("contract breadcrumbs_context"));
    await Mothtrap.flush(5000);
  },

  async fingerprint_override(env) {
    start(env);
    Mothtrap.captureException(makeError("first error"), { fingerprint: ["contract-group"] });
    Mothtrap.captureException(new TypeError("second error"), { fingerprint: ["contract-group"] });
    await Mothtrap.flush(5000);
  },

  async dedupe(env) {
    // Each error comes from the same code path, so the 10 events make 1 issue.
    // The first error object goes to captureException two times. The SDK
    // sends it one time. The loop guard applies only to errors that the app
    // did not catch, so these handled errors all go.
    start(env);
    for (let n = 0; n < 10; n++) {
      const error = makeError("contract dedupe");
      Mothtrap.captureException(error);
      if (n === 0) Mothtrap.captureException(error);
    }
    await Mothtrap.flush(5000);
  },

  async batching(env) {
    start(env);
    for (const n of [1, 2, 3]) Mothtrap.captureMessage(`Item ${n}`);
    await Mothtrap.flush(5000);
  },

  async idempotent_retry(env) {
    start(env);
    Mothtrap.captureMessage("Retry check");
    await Mothtrap.flush(15_000);
  },

  async retry_5xx(env) {
    start(env);
    Mothtrap.captureMessage("Retry check");
    await Mothtrap.flush(20_000);
  },

  async retry_after(env) {
    start(env);
    Mothtrap.captureMessage("Retry check");
    await Mothtrap.flush(15_000);
  },

  async retry_limit(env) {
    start(env);
    Mothtrap.captureMessage("Retry check");
    await Mothtrap.flush(30_000);
  },

  async rate_limit(env) {
    start(env);
    for (const n of [1, 2, 3, 4]) {
      Mothtrap.captureMessage(`Rate ${n}`);
      await Mothtrap.flush(1500);
    }
  },

  async unsupported_type(env) {
    start(env);
    for (const n of [1, 2]) {
      Mothtrap.captureMessage(`Type ${n}`);
      await Mothtrap.flush(3000);
    }
  },

  async unsupported_type_legacy_header(env) {
    start(env);
    for (const n of [1, 2]) {
      Mothtrap.captureMessage(`Type ${n}`);
      await Mothtrap.flush(3000);
    }
  },

  async protocol_header(env) {
    start(env);
    Mothtrap.captureMessage("Protocol check");
    await Mothtrap.flush(5000);
  },

  async invalid_key(env) {
    start(env, { key: env.disabledKey });
    for (const n of [1, 2, 3]) {
      Mothtrap.captureMessage(`Key ${n}`);
      await Mothtrap.flush(3000);
    }
  },

  async too_large(env) {
    start(env);
    for (const n of [1, 2, 3, 4]) {
      Mothtrap.captureMessage(`Large ${n}`, "info", {
        extra: { a: "a".repeat(1000), b: "b".repeat(1000), c: "c".repeat(1000) },
      });
    }
    await Mothtrap.flush(10_000);
  },

  async payload_budget(env) {
    start(env);
    const deep = {};
    let node = deep;
    for (let n = 0; n < 50; n++) {
      node.child = { level: n };
      node = node.child;
    }
    const wide = {};
    for (let n = 0; n < 5000; n++) wide[`key${n}`] = n;
    const shared = { text: "x".repeat(100_000) };
    const graph = {};
    for (let n = 0; n < 200; n++)
      graph[`k${n}`] = { a: shared, b: shared, list: new Array(1000).fill(shared) };
    Mothtrap.captureMessage("Budget check", "error", {
      extra: { deep, wide, long: "y".repeat(2_000_000), graph },
    });
    await Mothtrap.flush(10_000);
  },

  async browser_no_preflight(env) {
    start(env);
    unhandled(() => throwError("contract browser_no_preflight"));
    await sleep(50);
    await Mothtrap.flush(5000);
  },

  async browser_pagehide(env) {
    start(env);
    Mothtrap.captureException(makeError("contract browser_pagehide"));
    // The batch waits for its 5 second timer. Leave the page at once.
    location.href = "/next.html";
  },

  async server_key_in_browser(env) {
    start(env, { key: env.serverKey });
    for (const n of [1, 2, 3]) {
      Mothtrap.captureException(makeError(`server key ${n}`));
      await Mothtrap.flush(3000);
    }
  },

  // The origin key allows only https://allowed.example and its subdomains.
  // The page origin is http://127.0.0.1:<port>, so the server refuses it.
  async browser_origin_not_allowed(env) {
    start(env, { key: env.originKey });
    for (const n of [1, 2, 3]) {
      Mothtrap.captureException(makeError(`origin ${n}`));
      await Mothtrap.flush(3000);
    }
  },

  async sdk_never_throws(env) {
    const timeout = 2000;
    const cases = [];
    for (const name of ["down", "slow", "html"]) {
      const started = performance.now();
      let ok = true;
      try {
        start(env, { url: name === "down" ? env.downUrl : env.url, timeout });
        Mothtrap.captureException(makeError(`never throws ${name}`));
        await Mothtrap.flush(timeout);
        await Mothtrap.close(0);
      } catch {
        ok = false;
      }
      cases.push({ name, ok, ms: Math.round(performance.now() - started) });
    }
    return { timeout_ms: timeout, cases };
  },

  // The outage scenarios (PROTOCOL.md, section 7, "The outage pause").
  async outage_pause(env) {
    start(env);
    await sendEach("outage first");
    const started = performance.now();
    await sendEach("outage paused 1", "outage paused 2", "outage paused 3");
    return { paused_ms: Math.round(performance.now() - started) };
  },

  async outage_probe(env) {
    start(env);
    await sendEach("outage first");
    await pauseEnd(env);
    await sendEach("outage probe", "outage paused 1", "outage paused 2");
  },

  async outage_recovery(env) {
    start(env);
    await sendEach("outage first", "outage paused 1");
    await pauseEnd(env);
    await sendEach("outage back 1", "outage back 2", "outage back 3");
  },

  async outage_foreign_refusal(env) {
    start(env);
    await sendEach("outage first", "outage paused 1");
    await pauseEnd(env);
    await sendEach("outage probe", "outage paused 2");
    await pauseEnd(env);
    await sendEach("outage back");
  },

  async outage_queue(env) {
    start(env);
    Mothtrap.captureMessage("outage first");
    const first = Mothtrap.flush(15_000);
    await sleep(200);
    for (const n of [1, 2, 3]) Mothtrap.captureMessage(`outage waiting ${n}`);
    await first;
    await pauseEnd(env);
    await sendEach("outage back");
  },
};

// The steps are the same. Only the answers of the server are different.
scenarios.outage_proxy_error = scenarios.outage_pause;
scenarios.outage_html_answer = scenarios.outage_recovery;
scenarios.outage_redirect = scenarios.outage_recovery;
scenarios.outage_key_refused = scenarios.outage_recovery;
scenarios.outage_large_answer = scenarios.outage_recovery;
scenarios.outage_retry_after = scenarios.outage_recovery;

window.runScenario = async (name, env) => {
  const scenario = scenarios[name];
  if (!scenario) throw new Error(`The browser driver has no scenario ${name}.`);
  return (await scenario(env)) ?? {};
};
