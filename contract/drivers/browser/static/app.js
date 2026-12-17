// The app code of the browser contract driver. The driver calls
// runScenario(name, env) through Playwright. Each scenario returns an object
// that the driver prints as JSON.
/* global Rustybar */

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function start(env, options = {}) {
  return Rustybar.init({
    url: env.url,
    key: env.browserKey,
    release: env.release,
    environment: env.environment,
    ...options,
  });
}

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
    await Rustybar.flush(5000);
  },

  async handled_exception(env) {
    start(env);
    try {
      throwError("contract handled_exception");
    } catch (error) {
      Rustybar.captureException(error);
    }
    await Rustybar.flush(5000);
  },

  async frame_names(env) {
    start(env);
    try {
      outerFunction();
    } catch (error) {
      Rustybar.captureException(error);
    }
    await Rustybar.flush(5000);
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
    await Rustybar.flush(5000);
  },

  async message_template(env) {
    start(env);
    Rustybar.captureMessage("Order {order} failed", "error", { params: { order: 42 } });
    await Rustybar.flush(5000);
  },

  async log_levels(env) {
    start(env);
    for (const level of ["debug", "info", "warning", "error", "critical", "fatal"]) {
      Rustybar.captureMessage(`A ${level} message`, level);
    }
    await Rustybar.flush(5000);
  },

  async release_environment(env) {
    start(env);
    Rustybar.captureMessage("Release check");
    await Rustybar.flush(5000);
  },

  async user_default(env) {
    start(env);
    Rustybar.setUser({ id: 42, email: "ana@example.com", name: "Ana" });
    Rustybar.captureMessage("User check");
    await Rustybar.flush(5000);
  },

  async user_opt_in(env) {
    start(env, { sendUserEmail: true });
    Rustybar.setUser({ id: 42, email: "ana@example.com", name: "Ana" });
    Rustybar.captureMessage("User check");
    await Rustybar.flush(5000);
  },

  async breadcrumbs_context(env) {
    start(env);
    Rustybar.addBreadcrumb({ message: "first step", category: "checkout" });
    document.getElementById("pay").click();
    Rustybar.setTag("contract", "yes");
    Rustybar.setContext("order", { id: 7 });
    Rustybar.captureException(makeError("contract breadcrumbs_context"));
    await Rustybar.flush(5000);
  },

  async fingerprint_override(env) {
    start(env);
    Rustybar.captureException(makeError("first error"), { fingerprint: ["contract-group"] });
    Rustybar.captureException(new TypeError("second error"), { fingerprint: ["contract-group"] });
    await Rustybar.flush(5000);
  },

  async dedupe(env) {
    // Each error comes from the same code path, so the 10 events make 1 issue.
    // The first error object goes to captureException two times. The SDK
    // sends it one time. The loop guard applies only to errors that the app
    // did not catch, so these handled errors all go.
    start(env);
    for (let n = 0; n < 10; n++) {
      const error = makeError("contract dedupe");
      Rustybar.captureException(error);
      if (n === 0) Rustybar.captureException(error);
    }
    await Rustybar.flush(5000);
  },

  async batching(env) {
    start(env);
    for (const n of [1, 2, 3]) Rustybar.captureMessage(`Item ${n}`);
    await Rustybar.flush(5000);
  },

  async idempotent_retry(env) {
    start(env);
    Rustybar.captureMessage("Retry check");
    await Rustybar.flush(15_000);
  },

  async retry_5xx(env) {
    start(env);
    Rustybar.captureMessage("Retry check");
    await Rustybar.flush(20_000);
  },

  async retry_after(env) {
    start(env);
    Rustybar.captureMessage("Retry check");
    await Rustybar.flush(15_000);
  },

  async retry_limit(env) {
    start(env);
    Rustybar.captureMessage("Retry check");
    await Rustybar.flush(30_000);
  },

  async rate_limit(env) {
    start(env);
    for (const n of [1, 2, 3, 4]) {
      Rustybar.captureMessage(`Rate ${n}`);
      await Rustybar.flush(1500);
    }
  },

  async unsupported_type(env) {
    start(env);
    for (const n of [1, 2]) {
      Rustybar.captureMessage(`Type ${n}`);
      await Rustybar.flush(3000);
    }
  },

  async invalid_key(env) {
    start(env, { key: env.disabledKey });
    for (const n of [1, 2, 3]) {
      Rustybar.captureMessage(`Key ${n}`);
      await Rustybar.flush(3000);
    }
  },

  async too_large(env) {
    start(env);
    for (const n of [1, 2, 3, 4]) {
      Rustybar.captureMessage(`Large ${n}`, "info", {
        extra: { a: "a".repeat(1000), b: "b".repeat(1000), c: "c".repeat(1000) },
      });
    }
    await Rustybar.flush(10_000);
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
    Rustybar.captureMessage("Budget check", "error", {
      extra: { deep, wide, long: "y".repeat(2_000_000), graph },
    });
    await Rustybar.flush(10_000);
  },

  async browser_no_preflight(env) {
    start(env);
    unhandled(() => throwError("contract browser_no_preflight"));
    await sleep(50);
    await Rustybar.flush(5000);
  },

  async browser_pagehide(env) {
    start(env);
    Rustybar.captureException(makeError("contract browser_pagehide"));
    // The batch waits for its 5 second timer. Leave the page at once.
    location.href = "/next.html";
  },

  async server_key_in_browser(env) {
    start(env, { key: env.serverKey });
    for (const n of [1, 2, 3]) {
      Rustybar.captureException(makeError(`server key ${n}`));
      await Rustybar.flush(3000);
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
        Rustybar.captureException(makeError(`never throws ${name}`));
        await Rustybar.flush(timeout);
        await Rustybar.close(0);
      } catch {
        ok = false;
      }
      cases.push({ name, ok, ms: Math.round(performance.now() - started) });
    }
    return { timeout_ms: timeout, cases };
  },
};

window.runScenario = async (name, env) => {
  const scenario = scenarios[name];
  if (!scenario) throw new Error(`The browser driver has no scenario ${name}.`);
  return (await scenario(env)) ?? {};
};
