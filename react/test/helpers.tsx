import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { fakeFetch } from "../../browser/test/helpers";
import { getClient, init, type Options } from "../src/index";

// React runs act() only when this flag is true.
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// React 18 in development sends the errors of a render to window again. jsdom
// prints each error that no listener prevents. The SDK handler still runs.
addEventListener("error", (event) => event.preventDefault());

export const KEY = "mtp_fedcba9876543210fedcba9876543210";

/** Starts the SDK with a fake fetch. The global handlers are off unless the test turns them on. */
export function start(options: Partial<Options> = {}) {
  const fake = fakeFetch();
  init({
    url: "https://errors.example.com",
    key: KEY,
    fetch: fake.fetch,
    breadcrumbs: { console: false, fetch: false, xhr: false, navigation: false, clicks: false },
    globalHandlers: false,
    ...options,
  });
  return fake.sent;
}

export async function events(sent: ReturnType<typeof start>) {
  await getClient()?.flush(1000);
  return sent.flatMap((request) => request.batch.items.map((item) => item.data));
}

/** Renders a node in a new root and returns the container. */
export async function render(node: ReactNode, options?: Parameters<typeof createRoot>[1]) {
  const container = document.createElement("div");
  document.body.append(container);
  let root: Root | undefined;
  await act(async () => {
    root = createRoot(container, options);
    root.render(node);
  });
  return { container, root: root! };
}

export function CheckoutForm(): ReactNode {
  throw new Error("checkout failed");
}
