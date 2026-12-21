// The React app of the contract driver. The driver calls runScenario(name, env).
import {
  addBreadcrumb,
  captureException,
  ErrorBoundary,
  flush,
  init,
  setContext,
  setTag,
} from "@mothtrap/react";
import { createElement as h } from "react";
import { createRoot } from "react-dom/client";

function ExceptionBasic() {
  throw new Error("contract exception_basic");
}

function start(env, node) {
  init({
    url: env.url,
    key: env.browserKey,
    release: env.release,
    environment: env.environment,
  });
  createRoot(document.getElementById("app")).render(node);
}

/** Waits until the app shows the text. */
function shown(text) {
  return new Promise((resolve) => {
    const tick = () =>
      document.getElementById("app").textContent === text ? resolve() : setTimeout(tick, 10);
    tick();
  });
}

const scenarios = {
  async exception_basic(env) {
    start(env, h(ErrorBoundary, { fallback: h("p", null, "Fallback") }, h(ExceptionBasic)));
    await shown("Fallback");
    await flush(5000);
  },

  async breadcrumbs_context(env) {
    start(env, h("p", null, "ok"));
    addBreadcrumb({ message: "first step", category: "checkout" });
    addBreadcrumb({ message: "second step", category: "checkout" });
    setTag("contract", "yes");
    setContext("order", { id: 7 });
    captureException(new Error("contract breadcrumbs_context"));
    await flush(5000);
  },

  async protocol_header(env) {
    start(env, h("p", null, "ok"));
    captureException(new Error("contract protocol_header"));
    await flush(5000);
  },
};

window.runScenario = async (name, env) => {
  const scenario = scenarios[name];
  if (!scenario) throw new Error(`The React driver has no scenario ${name}.`);
  return (await scenario(env)) ?? {};
};
