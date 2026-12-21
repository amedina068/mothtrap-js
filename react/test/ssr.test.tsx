// @vitest-environment node
import { createInertiaApp } from "@inertiajs/react";
import type { ReactNode } from "react";
import { renderToString } from "react-dom/server";
import { expect, test } from "vitest";
import { ErrorBoundary, getClient, init, reactErrorHandler } from "../src/index";
import { instrumentInertia } from "../src/inertia";

const options = { url: "https://errors.example.com", key: "mtp_fedcba9876543210fedcba9876543210" };

function Checkout({ order }: { order: number }) {
  return <h1>Checkout {order}</h1>;
}

test("init starts nothing on the server, and a boundary renders its children", () => {
  expect(typeof window).toBe("undefined");
  expect(init(options)).toBeUndefined();
  expect(getClient()).toBeUndefined();
  const html = renderToString(
    <ErrorBoundary fallback={<p>Fallback.</p>}>
      <Checkout order={7} />
    </ErrorBoundary>,
  );
  expect(html).toContain("Checkout <!-- -->7");
  expect(reactErrorHandler()).toHaveProperty("onUncaughtError");
});

test("an Inertia SSR render with the SDK does not throw", async () => {
  // The types of createInertiaApp change between Inertia versions. The test uses the runtime API.
  const create = createInertiaApp as unknown as (
    options: Record<string, unknown>,
  ) => Promise<{ body: string }>;
  const { body } = await create({
    page: { component: "Checkout", props: { order: 7 }, url: "/checkout/7", version: "1" },
    render: renderToString,
    resolve: () => Checkout,
    setup({ App, props }: { App: (props: object) => ReactNode; props: object }) {
      init(options);
      return (
        <ErrorBoundary fallback={<p>Fallback.</p>}>
          <App {...props} />
        </ErrorBoundary>
      );
    },
  });
  expect(body).toContain("Checkout <!-- -->7");
});

test("instrumentInertia does nothing on the server", () => {
  const stop = instrumentInertia({
    on: () => {
      throw new Error("must not be called");
    },
  });
  expect(stop()).toBeUndefined();
});
