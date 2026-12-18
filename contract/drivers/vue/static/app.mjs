// The Vue app of the contract driver. The driver calls runScenario(name, env).
import {
  addBreadcrumb,
  captureException,
  createMothtrap,
  flush,
  setContext,
  setTag,
} from "@mothtrap/vue";
import { createApp, defineComponent, h } from "vue";

const CheckoutForm = defineComponent({
  name: "CheckoutForm",
  props: { orderId: Number },
  mounted() {
    throw new Error("contract vue_error_handler");
  },
  render: () => h("form", "Checkout"),
});

const ExceptionBasic = defineComponent({
  name: "ExceptionBasic",
  setup() {
    throw new Error("contract exception_basic");
  },
});

function start(env, root, configure = () => {}) {
  const app = createApp(root);
  configure(app);
  app.use(
    createMothtrap({
      url: env.url,
      key: env.browserKey,
      release: env.release,
      environment: env.environment,
      logErrors: false,
    }),
  );
  app.mount("#app");
  return app;
}

const scenarios = {
  async vue_error_handler(env) {
    let previousHandlerCalled = false;
    start(env, { render: () => h(CheckoutForm, { orderId: 7 }) }, (app) => {
      app.config.errorHandler = () => {
        previousHandlerCalled = true;
      };
    });
    await flush(5000);
    return { previous_handler_called: previousHandlerCalled };
  },

  async exception_basic(env) {
    start(env, { render: () => h(ExceptionBasic) });
    await flush(5000);
  },

  async breadcrumbs_context(env) {
    start(env, { render: () => h("p", "ok") });
    addBreadcrumb({ message: "first step", category: "checkout" });
    addBreadcrumb({ message: "second step", category: "checkout" });
    setTag("contract", "yes");
    setContext("order", { id: 7 });
    captureException(new Error("contract breadcrumbs_context"));
    await flush(5000);
  },

  async protocol_header(env) {
    start(env, { render: () => h("p", "ok") });
    captureException(new Error("contract protocol_header"));
    await flush(5000);
  },
};

window.runScenario = async (name, env) => {
  const scenario = scenarios[name];
  if (!scenario) throw new Error(`The Vue driver has no scenario ${name}.`);
  return (await scenario(env)) ?? {};
};
