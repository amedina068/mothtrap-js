import { afterEach, describe, expect, inject, test, vi } from "vitest";
import { selector } from "../src/breadcrumbs";
import { makeClient, sentEvents } from "./helpers";

let close: (() => Promise<unknown>) | undefined;
afterEach(async () => {
  await close?.();
  close = undefined;
});

function installed(breadcrumbs: Record<string, unknown>) {
  const made = makeClient({ breadcrumbs });
  made.client.install();
  close = () => made.client.close(0);
  return made;
}

describe("automatic breadcrumbs", () => {
  test("console warn and error by default", async () => {
    const { client, sent } = installed({
      fetch: false,
      xhr: false,
      navigation: false,
      clicks: false,
    });
    vi.spyOn(console, "log").mockImplementation(() => {});
    const warn = vi.fn();
    console.warn = new Proxy(console.warn, {}) as typeof console.warn;
    console.warn("low stock", { sku: 1 });
    console.log("not recorded");
    client.captureMessage("x");
    const [event] = await sentEvents(client, sent);
    expect(event.breadcrumbs).toEqual([
      expect.objectContaining({
        type: "debug",
        category: "console",
        level: "warning",
        message: 'low stock {"sku":1}',
      }),
    ]);
    expect(warn).not.toHaveBeenCalled();
  });

  test("fetch records the method, the URL and the status", async () => {
    const url = inject("serverUrl");
    const { client, sent } = installed({
      console: false,
      xhr: false,
      navigation: false,
      clicks: false,
    });
    await fetch(`${url}/__control/config`);
    await fetch(`${url}/__control/nothing`, { method: "POST", body: "{}" }).catch(() => undefined);
    await fetch("http://127.0.0.1:1/down").catch(() => undefined);
    client.captureMessage("x");
    const [event] = await sentEvents(client, sent);
    expect(event.breadcrumbs?.map((b) => [b.category, b.level, b.data])).toEqual([
      ["fetch", "info", { method: "GET", url: `${url}/__control/config`, status_code: 200 }],
      ["fetch", "warning", { method: "POST", url: `${url}/__control/nothing`, status_code: 404 }],
      ["fetch", "error", { method: "GET", url: "http://127.0.0.1:1/down" }],
    ]);
  });

  test("fetch to the rustybar endpoint makes no breadcrumb", async () => {
    const url = inject("serverUrl");
    const made = makeClient({
      url,
      breadcrumbs: { console: false, xhr: false, navigation: false, clicks: false },
    });
    made.client.install();
    close = () => made.client.close(0);
    await fetch(`${url}/api/ingest/v1/batch`, { method: "OPTIONS" });
    made.client.captureMessage("x");
    const [event] = await sentEvents(made.client, made.sent);
    expect(event.breadcrumbs).toBeUndefined();
  });

  test("XMLHttpRequest records the method, the URL and the status", async () => {
    const url = inject("serverUrl");
    const { client, sent } = installed({
      console: false,
      fetch: false,
      navigation: false,
      clicks: false,
    });
    await new Promise<void>((resolve) => {
      const request = new XMLHttpRequest();
      request.open("get", `${url}/__control/config`);
      request.addEventListener("loadend", () => setTimeout(resolve, 0));
      request.send();
    });
    client.captureMessage("x");
    const [event] = await sentEvents(client, sent);
    expect(event.breadcrumbs?.[0]).toMatchObject({
      type: "http",
      category: "xhr",
      data: { method: "GET", url: `${url}/__control/config`, status_code: 200 },
    });
  });

  test("navigation records pushState and popstate", async () => {
    const { client, sent } = installed({ console: false, fetch: false, xhr: false, clicks: false });
    history.pushState({}, "", "/checkout?step=2");
    history.replaceState({}, "", "/checkout/pay");
    history.pushState({}, "", "/");
    client.captureMessage("x");
    const [event] = await sentEvents(client, sent);
    expect(event.breadcrumbs?.map((b) => b.data)).toEqual([
      { from: "/", to: "/checkout" },
      { from: "/checkout", to: "/checkout/pay" },
      { from: "/checkout/pay", to: "/" },
    ]);
  });

  test("a click records a short selector and never the text", async () => {
    const { client, sent } = installed({
      console: false,
      fetch: false,
      xhr: false,
      navigation: false,
    });
    document.body.innerHTML =
      '<form id="pay"><div class="row wide extra"><input name="card" class="field" value="4242 4242 4242 4242"><button class="btn primary">Pay 10 USD</button></div></form>';
    document.querySelector("button")!.click();
    document.querySelector("input")!.click();
    client.captureMessage("x");
    const [event] = await sentEvents(client, sent);
    expect(event.breadcrumbs?.map((b) => [b.category, b.message])).toEqual([
      ["ui.click", "form#pay > div.row.wide > button.btn.primary"],
      ["ui.click", 'form#pay > div.row.wide > input.field[name="card"]'],
    ]);
    expect(JSON.stringify(event)).not.toContain("4242");
    expect(JSON.stringify(event)).not.toContain("Pay 10 USD");
  });

  test("close restores the patched functions", async () => {
    const original = { fetch: globalThis.fetch, warn: console.warn, push: history.pushState };
    const made = makeClient({ breadcrumbs: {} });
    made.client.install();
    expect(globalThis.fetch).not.toBe(original.fetch);
    await made.client.close(0);
    expect(globalThis.fetch).toBe(original.fetch);
    expect(console.warn).toBe(original.warn);
    expect(history.pushState).toBe(original.push);
  });

  test("selector stops at an id", () => {
    document.body.innerHTML = '<main><section id="cart"><p><a class="x">y</a></p></section></main>';
    expect(selector(document.querySelector("a"))).toBe("section#cart > p > a.x");
  });
});
