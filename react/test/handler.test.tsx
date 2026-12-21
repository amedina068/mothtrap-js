import { act, Component, type ReactNode } from "react";
import { createRoot, hydrateRoot } from "react-dom/client";
import { afterEach, describe, expect, test, vi } from "vitest";
import { close, type ReactRootErrorHandlers, reactErrorHandler } from "../src/index";
import { CheckoutForm, events, render, start } from "./helpers";

// The error options of a root are React 19 only. This file runs on React 19.

afterEach(async () => {
  await close(0);
});

/**
 * Renders with no act(). In act(), React 19 throws an uncaught error from act
 * and does not call onUncaughtError.
 */
async function renderOutsideAct(node: ReactNode, handlers: ReactRootErrorHandlers) {
  const flag = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
  flag.IS_REACT_ACT_ENVIRONMENT = false;
  try {
    await new Promise<void>((resolve) => {
      createRoot(document.createElement("div"), {
        ...handlers,
        onUncaughtError: (error, errorInfo) => {
          handlers.onUncaughtError(error, errorInfo);
          resolve();
        },
      }).render(node);
    });
  } finally {
    flag.IS_REACT_ACT_ENVIRONMENT = true;
  }
}

/** An error boundary of the app, not of this package. */
class AppBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  override state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  override render() {
    return this.state.failed ? <p>App fallback.</p> : this.props.children;
  }
}

describe("reactErrorHandler", () => {
  test("onUncaughtError sends the error with the component stack, one time", async () => {
    const sent = start({ globalHandlers: true });
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    await renderOutsideAct(
      <main>
        <CheckoutForm />
      </main>,
      reactErrorHandler(),
    );
    const list = await events(sent);
    expect(list).toHaveLength(1);
    expect(list[0].exceptions?.[0]).toMatchObject({
      message: "checkout failed",
      mechanism: { type: "react.uncaught_error", handled: false },
    });
    expect(list[0].contexts?.framework).toMatchObject({ name: "react", component: "CheckoutForm" });
    expect(list[0].contexts?.framework?.component_stack).toMatch(/at main/);
    expect(error).toHaveBeenCalledTimes(1);
  });

  test("onCaughtError sends an error that a boundary of the app caught", async () => {
    const sent = start();
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { container } = await render(
      <AppBoundary>
        <CheckoutForm />
      </AppBoundary>,
      reactErrorHandler(),
    );
    expect(container.textContent).toBe("App fallback.");
    const [event] = await events(sent);
    expect(event.exceptions?.[0].mechanism).toEqual({ type: "react.caught_error", handled: false });
    expect(event.contexts?.framework?.component_stack).toMatch(/at AppBoundary/);
  });

  test("onRecoverableError sends a hydration error as handled", async () => {
    const sent = start();
    vi.spyOn(console, "error").mockImplementation(() => {});
    const container = document.createElement("div");
    container.innerHTML = "<p>Server text</p>";
    document.body.append(container);
    await act(async () => {
      hydrateRoot(container, <p>Client text</p>, reactErrorHandler());
    });
    expect(container.textContent).toBe("Client text");
    const [event] = await events(sent);
    expect(event.exceptions?.[0].mechanism).toEqual({
      type: "react.recoverable_error",
      handled: true,
    });
  });

  test("the handlers of the app run in place of the console log", async () => {
    start();
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const onCaughtError = vi.fn();
    await render(
      <AppBoundary>
        <CheckoutForm />
      </AppBoundary>,
      reactErrorHandler({ onCaughtError }),
    );
    expect(onCaughtError).toHaveBeenCalledTimes(1);
    expect((onCaughtError.mock.calls[0][0] as Error).message).toBe("checkout failed");
    expect(onCaughtError.mock.calls[0][1].componentStack).toMatch(/at CheckoutForm/);
    expect(error).not.toHaveBeenCalled();
  });

  test("logErrors false keeps the console quiet", async () => {
    const sent = start();
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    await renderOutsideAct(<CheckoutForm />, reactErrorHandler({ logErrors: false }));
    expect(error).not.toHaveBeenCalled();
    expect(await events(sent)).toHaveLength(1);
  });

  test("with no client, the handlers only log", () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const failure = new Error("no client");
    reactErrorHandler().onUncaughtError(failure, { componentStack: "\n    at App" });
    expect(error).toHaveBeenCalledWith(failure);
  });
});
