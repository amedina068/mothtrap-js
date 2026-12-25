import {
  act,
  Component,
  forwardRef,
  memo,
  version as reactVersion,
  useEffect,
  useState,
} from "react";
import { afterEach, describe, expect, test, vi } from "vitest";
import {
  addBreadcrumb,
  captureMessage,
  close,
  componentName,
  ErrorBoundary,
  type FallbackProps,
  getClient,
  init,
  setTag,
  setUser,
  withErrorBoundary,
} from "../src/index";
import { SDK_VERSION } from "../src/version";
import { CheckoutForm, events, KEY, render, start } from "./helpers";

afterEach(async () => {
  await close(0);
});

const flaky = { fail: true };

function Flaky() {
  if (flaky.fail) throw new Error("flaky");
  return <p>Loaded.</p>;
}

function Counter() {
  const [count] = useState(3);
  return <p>{count}</p>;
}

function Price({ amount }: { amount: number }) {
  if (amount < 0) throw new Error("negative price");
  return <p>{amount}</p>;
}

describe("ErrorBoundary", () => {
  test("an event has the user and the breadcrumbs from before the first render", async () => {
    const sent = start();
    vi.spyOn(console, "error").mockImplementation(() => {});
    setUser({ id: 7, username: "ana", plan: "pro" });
    addBreadcrumb({ message: "before the first render" });
    await render(
      <ErrorBoundary fallback={<p>Something went wrong.</p>}>
        <CheckoutForm />
      </ErrorBoundary>,
    );
    const [event] = await events(sent);
    expect(event.user).toMatchObject({ id: "7", username: "ana", data: { plan: "pro" } });
    expect(event.breadcrumbs?.map(({ message }) => message)).toContain("before the first render");
  });

  test("an error in a child makes an event with the component stack, and the fallback renders", async () => {
    const sent = start();
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { container } = await render(
      <ErrorBoundary fallback={<p>Something went wrong.</p>}>
        <section>
          <CheckoutForm />
        </section>
      </ErrorBoundary>,
    );
    expect(container.textContent).toBe("Something went wrong.");
    const [event, ...rest] = await events(sent);
    expect(rest).toHaveLength(0);
    expect(event.exceptions?.[0]).toMatchObject({
      type: "Error",
      message: "checkout failed",
      mechanism: { type: "react.error_boundary", handled: false },
    });
    const framework = event.contexts?.framework;
    expect(framework).toMatchObject({
      name: "react",
      version: reactVersion,
      component: "CheckoutForm",
    });
    expect(framework?.component_stack).toMatch(/^\s*at CheckoutForm/);
    expect(framework?.component_stack).toMatch(/at section/);
    expect(framework?.component_stack).toMatch(/at ErrorBoundary/);
    expect(sent[0].batch.sdk).toEqual({
      name: "mothtrap.javascript.react",
      version: SDK_VERSION,
      integrations: ["react.error_boundary", "react.error_handler"],
      packages: [
        { name: "npm:@mothtrap/react", version: SDK_VERSION },
        { name: "npm:@mothtrap/browser", version: SDK_VERSION },
      ],
    });
  });

  test("the fallback function gets the error, the component stack and resetError", async () => {
    start();
    vi.spyOn(console, "error").mockImplementation(() => {});
    flaky.fail = true;
    const seen: FallbackProps[] = [];
    const onReset = vi.fn();
    const { container } = await render(
      <ErrorBoundary
        onReset={onReset}
        fallback={(props) => {
          seen.push(props);
          return (
            <button type="button" onClick={props.resetError}>
              Try again
            </button>
          );
        }}
      >
        <Flaky />
      </ErrorBoundary>,
    );
    const last = seen.at(-1)!;
    expect((last.error as Error).message).toBe("flaky");
    expect(last.componentStack).toMatch(/at Flaky/);
    flaky.fail = false;
    await act(async () => container.querySelector("button")!.click());
    expect(container.textContent).toBe("Loaded.");
    expect(onReset).toHaveBeenCalledTimes(1);
    expect((onReset.mock.calls[0][0] as Error).message).toBe("flaky");
    expect(onReset.mock.calls[0][1]).toMatch(/at Flaky/);
  });

  test("onError gets the error, the component stack and the event id", async () => {
    start();
    vi.spyOn(console, "error").mockImplementation(() => {});
    const onError = vi.fn();
    await render(
      <ErrorBoundary onError={onError}>
        <CheckoutForm />
      </ErrorBoundary>,
    );
    expect(onError).toHaveBeenCalledTimes(1);
    const [error, componentStack, eventId] = onError.mock.calls[0];
    expect((error as Error).message).toBe("checkout failed");
    expect(componentStack).toMatch(/at CheckoutForm/);
    expect(eventId).toMatch(/^[0-9a-f-]{36}$/);
  });

  test("the tags and contexts props add to the scope", async () => {
    const sent = start();
    vi.spyOn(console, "error").mockImplementation(() => {});
    setTag("page", "checkout");
    await render(
      <ErrorBoundary tags={{ section: "payment" }} contexts={{ order: { id: 7 } }}>
        <CheckoutForm />
      </ErrorBoundary>,
    );
    const [event] = await events(sent);
    expect(event.tags).toEqual({ page: "checkout", section: "payment" });
    expect(event.contexts?.order).toEqual({ id: 7 });
    expect(event.contexts?.framework?.name).toBe("react");
  });

  test("with no fallback, the boundary renders nothing", async () => {
    start();
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { container } = await render(
      <main>
        <ErrorBoundary>
          <CheckoutForm />
        </ErrorBoundary>
      </main>,
    );
    expect(container.innerHTML).toBe("<main></main>");
  });

  test("with no client, the boundary still renders the fallback and onError gets no event id", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect(getClient()).toBeUndefined();
    const onError = vi.fn();
    const { container } = await render(
      <ErrorBoundary fallback={<p>Fallback.</p>} onError={onError}>
        <CheckoutForm />
      </ErrorBoundary>,
    );
    expect(container.textContent).toBe("Fallback.");
    expect(onError.mock.calls[0][2]).toBeUndefined();
  });

  test("a boundary with no error renders the children and sends nothing", async () => {
    const sent = start();
    const { container } = await render(
      <ErrorBoundary fallback={<p>Fallback.</p>}>
        <Counter />
      </ErrorBoundary>,
    );
    expect(container.textContent).toBe("3");
    expect(await events(sent)).toHaveLength(0);
  });
});

describe("withErrorBoundary", () => {
  test("it wraps the component in an ErrorBoundary with the options", async () => {
    const sent = start();
    vi.spyOn(console, "error").mockImplementation(() => {});
    const Safe = withErrorBoundary(Price, { fallback: <p>No price.</p>, tags: { area: "price" } });
    expect(Safe.displayName).toBe("withErrorBoundary(Price)");
    const ok = await render(<Safe amount={5} />);
    expect(ok.container.textContent).toBe("5");
    const bad = await render(<Safe amount={-1} />);
    expect(bad.container.textContent).toBe("No price.");
    const [event] = await events(sent);
    expect(event.exceptions?.[0].message).toBe("negative price");
    expect(event.tags).toEqual({ area: "price" });
    expect(event.contexts?.framework?.component).toBe("Price");
  });
});

describe("init", () => {
  test("enabled false starts nothing", () => {
    expect(init({ url: "https://errors.example.com", key: KEY, enabled: false })).toBeUndefined();
    expect(getClient()).toBeUndefined();
  });

  test("the browser API is re-exported", async () => {
    const sent = start();
    captureMessage("from the react package");
    expect((await events(sent))[0].message).toEqual({ formatted: "from the react package" });
  });
});

describe("componentName", () => {
  test("it reads the first name of the component stack", () => {
    expect(
      componentName("\n    at CheckoutForm (http://localhost/src/App.tsx:3:9)\n    at div"),
    ).toBe("CheckoutForm");
    expect(componentName("\n    in CheckoutForm (at App.js:3)\n    in div")).toBe("CheckoutForm");
    expect(componentName("\n    at Xe\n    at main")).toBe("Xe");
    expect(componentName("")).toBeUndefined();
    expect(componentName(null)).toBeUndefined();
  });
});

test("the version constant is the version of package.json", async () => {
  const { readFileSync } = await import("node:fs");
  const pkg = JSON.parse(readFileSync(`${process.cwd()}/package.json`, "utf8"));
  expect(SDK_VERSION).toBe(pkg.version);
});

let clicks = 0;
function Hook({ error }: Pick<FallbackProps, "error">) {
  const [count, setCount] = useState(0);
  clicks = count;
  return (
    <button type="button" onClick={() => setCount(count + 1)}>
      {`${(error as Error).message} ${count}`}
    </button>
  );
}
class ClassFallback extends Component<FallbackProps, { count: number }> {
  override state = { count: 0 };
  override render() {
    return (
      <button type="button" onClick={() => this.setState({ count: this.state.count + 1 })}>
        {`${(this.props.error as Error).message} ${this.state.count}`}
      </button>
    );
  }
}

describe("a fallback that is a component", () => {
  const press = (container: HTMLElement) =>
    act(async () => container.querySelector("button")!.click());

  test.each([
    ["a function with a hook", Hook],
    ["a new function for each render", undefined],
    ["a class", ClassFallback],
    ["memo", memo(Hook)],
    ["forwardRef", forwardRef<unknown, FallbackProps>((props) => <Hook {...props} />)],
  ])("%s keeps its state between renders", async (_, fallback) => {
    const sent = start();
    vi.spyOn(console, "error").mockImplementation(() => {});
    const tree = () => (
      <ErrorBoundary fallback={fallback ?? ((props) => Hook(props))}>
        <CheckoutForm />
      </ErrorBoundary>
    );
    const { container, root } = await render(tree());
    expect(container.textContent).toBe("checkout failed 0");
    await press(container);
    await press(container);
    await act(async () => root.render(tree()));
    expect(container.textContent).toBe("checkout failed 2");
    expect(await events(sent)).toHaveLength(1);
  });

  test("a new error after a reset starts with a new state", async () => {
    start();
    vi.spyOn(console, "error").mockImplementation(() => {});
    let reset = () => {};
    const { container } = await render(
      <ErrorBoundary
        fallback={(props) => {
          reset = props.resetError;
          return Hook(props);
        }}
      >
        <CheckoutForm />
      </ErrorBoundary>,
    );
    await press(container);
    expect(clicks).toBe(1);
    await act(async () => reset());
    expect(container.textContent).toBe("checkout failed 0");
  });

  test("an error of the fallback goes to the next boundary", async () => {
    const sent = start();
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { container } = await render(
      <ErrorBoundary fallback={<p>outer</p>}>
        <ErrorBoundary
          fallback={() => {
            throw new Error("fallback failed");
          }}
        >
          <CheckoutForm />
        </ErrorBoundary>
      </ErrorBoundary>,
    );
    expect(container.textContent).toBe("outer");
    const messages = (await events(sent)).map((event) => event.exceptions?.[0].message);
    expect(messages).toContain("fallback failed");
  });
});

type Account = { id: number; username: string } | null;
// The hook of the README.
function App({ user }: { user: Account }) {
  useEffect(() => {
    setUser(user ? { id: user.id, username: user.username } : null);
  }, [user]);
  return null;
}

test("a guest, a login and a logout keep the address with the hook of the README", async () => {
  const sent = start();
  const { root } = await render(<App user={null} />);
  captureMessage("guest");
  await act(async () => root.render(<App user={{ id: 1, username: "ana" }} />));
  captureMessage("login");
  await act(async () => root.render(<App user={null} />));
  captureMessage("logout");
  expect((await events(sent)).map((event) => event.user)).toEqual([
    { infer_ip: true },
    { id: "1", username: "ana", infer_ip: true },
    { infer_ip: true },
  ]);
});
