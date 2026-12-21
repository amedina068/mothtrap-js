import { version as reactVersion, useEffect } from "react";
import { afterEach, expect, test, vi } from "vitest";
import { close, ErrorBoundary, reactErrorHandler } from "../src/index";
import { CheckoutForm, events, render, start } from "./helpers";

// React 18 in development renders a failed component again inside a fake DOM
// event. The browser then reports the error to window, and the global handler
// of @mothtrap/browser sees it before the error boundary does. React 19 and the
// production builds do not do this.
const react18Dev = reactVersion.startsWith("18.");
const react19 = reactVersion.startsWith("19.");

let windowErrors: unknown[] = [];
const onWindowError = (event: ErrorEvent) => windowErrors.push(event.error);

afterEach(async () => {
  removeEventListener("error", onWindowError);
  windowErrors = [];
  await close(0);
});

function SaveDraft() {
  useEffect(() => {
    throw new Error("effect failed");
  }, []);
  return <p>Draft.</p>;
}

const shared = new Error("shared failure");

function Fails(): never {
  throw shared;
}

function watchWindow() {
  addEventListener("error", onWindowError);
}

test("an error in a render that a boundary catches makes one event", async () => {
  const sent = start({ globalHandlers: true });
  watchWindow();
  vi.spyOn(console, "error").mockImplementation(() => {});
  const { container } = await render(
    <ErrorBoundary fallback={<p>Fallback.</p>}>
      <CheckoutForm />
    </ErrorBoundary>,
  );
  expect(container.textContent).toBe("Fallback.");
  const list = await events(sent);
  expect(list).toHaveLength(1);
  expect(list[0].exceptions?.[0].message).toBe("checkout failed");
  if (react18Dev) {
    // The window saw the error first. The loop guard of the core drops the
    // report of the boundary: same title, same frame, less than 1 second.
    expect(windowErrors.length).toBeGreaterThan(0);
    expect(list[0].exceptions?.[0].mechanism?.type).toBe("onerror");
  } else {
    expect(windowErrors).toHaveLength(0);
    expect(list[0].exceptions?.[0].mechanism?.type).toBe("react.error_boundary");
  }
});

test("an error in an effect that a boundary catches makes one event", async () => {
  const sent = start({ globalHandlers: true });
  watchWindow();
  vi.spyOn(console, "error").mockImplementation(() => {});
  const { container } = await render(
    <ErrorBoundary fallback={<p>Fallback.</p>}>
      <SaveDraft />
    </ErrorBoundary>,
  );
  expect(container.textContent).toBe("Fallback.");
  const list = await events(sent);
  expect(list).toHaveLength(1);
  expect(list[0].exceptions?.[0].message).toBe("effect failed");
  // React 18 in development sends the same error object to window. The core
  // keeps each error object that it sent in a WeakSet and drops it the next time.
  if (react18Dev) expect(windowErrors.length).toBeGreaterThan(0);
  else expect(windowErrors).toHaveLength(0);
});

test("one error object that two boundaries see makes one event", async () => {
  const sent = start({ globalHandlers: true });
  vi.spyOn(console, "error").mockImplementation(() => {});
  await render(
    <>
      <ErrorBoundary>
        <Fails />
      </ErrorBoundary>
      <ErrorBoundary>
        <Fails />
      </ErrorBoundary>
    </>,
  );
  expect(await events(sent)).toHaveLength(1);
});

test.runIf(react19)(
  "with reactErrorHandler, an error that an ErrorBoundary catches makes one event, from the boundary",
  async () => {
    const sent = start({ globalHandlers: true });
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    await render(
      <ErrorBoundary tags={{ section: "payment" }}>
        <CheckoutForm />
      </ErrorBoundary>,
      reactErrorHandler(),
    );
    const list = await events(sent);
    expect(list).toHaveLength(1);
    expect(list[0].exceptions?.[0].mechanism?.type).toBe("react.error_boundary");
    expect(list[0].tags).toEqual({ section: "payment" });
    // React does not log a caught error when the root has onCaughtError. The handler logs it.
    expect(error).toHaveBeenCalledTimes(1);
  },
);
