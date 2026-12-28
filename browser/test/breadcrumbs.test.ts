import { afterEach, describe, expect, inject, test, vi } from "vitest";
import { isWrapper, selector } from "../src/breadcrumbs";
import { parseStack } from "../src/index";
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
    await fetch(`${url}/__control/config`, { headers: { "mothtrap-control": "1" } });
    await fetch(`${url}/nothing`, { method: "POST", body: "{}" }).catch(() => undefined);
    await fetch("http://127.0.0.1:1/down").catch(() => undefined);
    client.captureMessage("x");
    const [event] = await sentEvents(client, sent);
    expect(event.breadcrumbs?.map((b) => [b.category, b.level, b.data])).toEqual([
      ["fetch", "info", { method: "GET", url: `${url}/__control/config`, status_code: 200 }],
      ["fetch", "warning", { method: "POST", url: `${url}/nothing`, status_code: 404 }],
      ["fetch", "error", { method: "GET", url: "http://127.0.0.1:1/down" }],
    ]);
  });

  test("fetch to the Mothtrap endpoint makes no breadcrumb", async () => {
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
      request.open("get", `${url}/nothing`);
      request.addEventListener("loadend", () => setTimeout(resolve, 0));
      request.send();
    });
    client.captureMessage("x");
    const [event] = await sentEvents(client, sent);
    expect(event.breadcrumbs?.[0]).toMatchObject({
      type: "http",
      category: "xhr",
      data: { method: "GET", url: `${url}/nothing`, status_code: 404 },
    });
  });

  test("one XMLHttpRequest object with many requests makes one breadcrumb for each", async () => {
    const url = inject("serverUrl");
    const { client } = installed({ console: false, clicks: false });
    const add = vi.spyOn(client, "addBreadcrumb");
    const request = new XMLHttpRequest();
    for (let n = 0; n < 5; n++) {
      request.open("GET", `${url}/other`);
      request.open("GET", `${url}/poll${n}`);
      await new Promise((resolve) => {
        request.onloadend = resolve;
        request.send();
      });
    }
    expect(add.mock.calls.map(([crumb]) => crumb.data?.url)).toEqual(
      [0, 1, 2, 3, 4].map((n) => `${url}/poll${n}`),
    );
  });

  test.each(["readystatechange", "load", "loadend"])(
    "the breadcrumb of an XMLHttpRequest is there in the %s listener of the app",
    async (type) => {
      const url = inject("serverUrl");
      const { client, sent } = installed({ console: false, clicks: false });
      await new Promise<void>((resolve) => {
        const request = new XMLHttpRequest();
        // Before open(), as many old examples do.
        request.addEventListener(type, () => {
          if (request.readyState !== 4) return;
          client.captureException(new Error("Request failed"));
          resolve();
        });
        request.open("GET", `${url}/nothing`);
        request.send();
      });
      const [event] = await sentEvents(client, sent);
      expect(event.breadcrumbs?.map((crumb) => crumb.data)).toEqual([
        { method: "GET", url: `${url}/nothing`, status_code: 404 },
      ]);
    },
  );

  test("a getter that logs does not call the console wrapper again", () => {
    const { client } = makeClient({ breadcrumbs: { fetch: false, xhr: false, clicks: false } });
    const original = vi.spyOn(console, "warn").mockImplementation(() => {});
    client.install();
    const value = new Proxy(
      { a: 1 },
      {
        get(target, key) {
          console.warn("read", value);
          return Reflect.get(target, key);
        },
      },
    );
    console.warn(value);
    expect(original.mock.calls.length).toBeLessThan(20);
    void client.close(0);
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

  test("breadcrumbs: false installs no wrapper", async () => {
    const original = globalThis.fetch;
    const made = makeClient({ breadcrumbs: false });
    made.client.install();
    expect(globalThis.fetch).toBe(original);
    made.client.addBreadcrumb({ message: "my own" });
    made.client.captureMessage("x");
    const [event] = await sentEvents(made.client, made.sent);
    expect(event.breadcrumbs).toHaveLength(1);
    await made.client.close(0);
  });

  test("selector stops at an id", () => {
    document.body.innerHTML = '<main><section id="cart"><p><a class="x">y</a></p></section></main>';
    expect(selector(document.querySelector("a"))).toBe("section#cart > p > a.x");
  });
});

describe("the URLs of HTTP breadcrumbs (J1)", () => {
  const only = { console: false, xhr: false, navigation: false, clicks: false };
  let realFetch: typeof fetch;
  const stubFetch = (impl: (...args: unknown[]) => unknown) => {
    realFetch = globalThis.fetch;
    globalThis.fetch = impl as typeof fetch;
  };
  afterEach(() => {
    if (realFetch) globalThis.fetch = realFetch;
  });

  test("fetch keeps the origin and the path only", async () => {
    stubFetch(async () => new Response("ok"));
    const { client, sent } = installed(only);
    await fetch("https://user:pw@api.example/x?token=SECRET123&a=1#access_token=FRAG");
    await fetch("/relative/path?code=OAUTH");
    client.captureMessage("x");
    const [event] = await sentEvents(client, sent);
    expect(event.breadcrumbs?.map((b) => b.data?.url)).toEqual([
      "https://api.example/x",
      "http://localhost:3000/relative/path",
    ]);
    const text = JSON.stringify(event);
    for (const secret of ["SECRET123", "FRAG", "pw@", "OAUTH"]) expect(text).not.toContain(secret);
  });

  test("XMLHttpRequest keeps the origin and the path only", async () => {
    const url = inject("serverUrl");
    const { client, sent } = installed({ ...only, fetch: false, xhr: true });
    await new Promise<void>((resolve) => {
      const request = new XMLHttpRequest();
      request.open("GET", `${url}/nothing?token=SECRET123#frag`);
      request.addEventListener("loadend", () => setTimeout(resolve, 0));
      request.send();
    });
    client.captureMessage("x");
    const [event] = await sentEvents(client, sent);
    expect(event.breadcrumbs?.[0]?.data?.url).toBe(`${url}/nothing`);
  });

  test("urlQuery: true keeps the query and filters sensitive parameters", async () => {
    stubFetch(async () => new Response("ok"));
    const { client, sent } = installed({ ...only, urlQuery: true });
    await fetch("https://user:pw@api.example/x?token=SECRET123&page=2#access_token=FRAG");
    client.captureMessage("x");
    const [event] = await sentEvents(client, sent);
    expect(decodeURI(String(event.breadcrumbs?.[0]?.data?.url))).toBe(
      "https://api.example/x?token=[Filtered]&page=2",
    );
  });
});

describe("the wrappers keep the native behavior (J4)", () => {
  const only = { console: false, xhr: false, navigation: false, clicks: false };
  let realFetch: typeof fetch;
  afterEach(() => {
    globalThis.fetch = realFetch;
  });

  test("fetch with an input that has no url property does not throw", async () => {
    realFetch = globalThis.fetch;
    let calls = 0;
    globalThis.fetch = (async () => {
      calls++;
      return new Response("ok");
    }) as typeof fetch;
    const { client, sent } = installed(only);
    const input = { toString: () => "https://api.example/y?k=v" };
    const response = await fetch(input as unknown as string);
    expect(await response.text()).toBe("ok");
    await fetch(location as unknown as string);
    expect(calls).toBe(2);
    client.captureMessage("x");
    const [event] = await sentEvents(client, sent);
    expect(event.breadcrumbs?.map((b) => b.data?.url)).toEqual([
      "https://api.example/y",
      "http://localhost:3000/",
    ]);
  });

  test("fetch returns the result unchanged when it is not a promise", () => {
    realFetch = globalThis.fetch;
    const odd = { odd: true };
    globalThis.fetch = (() => odd) as unknown as typeof fetch;
    installed(only);
    expect(fetch("https://api.example/z")).toBe(odd);
  });

  test("fetch keeps the native error of a bad input", async () => {
    realFetch = globalThis.fetch;
    globalThis.fetch = ((input: unknown) => {
      if (input === null) return Promise.reject(new TypeError("native"));
      return Promise.resolve(new Response("ok"));
    }) as typeof fetch;
    installed(only);
    await expect(fetch(null as unknown as string)).rejects.toThrow("native");
  });

  test("XMLHttpRequest open and send keep the native errors", () => {
    realFetch = globalThis.fetch;
    const errors = () => {
      const out: string[] = [];
      for (const step of [
        (r: XMLHttpRequest) => r.send(),
        (r: XMLHttpRequest) => r.open("GET", "http://[bad"),
        (r: XMLHttpRequest) => r.open("GET", { toString: () => "/ok?x=1" } as unknown as string),
      ]) {
        try {
          step(new XMLHttpRequest());
          out.push("no error");
        } catch (error) {
          out.push(String(error));
        }
      }
      return out;
    };
    const native = errors();
    expect(native[0]).not.toBe("no error");
    installed({ ...only, fetch: false, xhr: true });
    expect(errors()).toEqual(native);
  });
});

/** An object with many keys. It counts each read of a value. */
function wide(count: number) {
  const reads = { count: 0 };
  const object: Record<string, unknown> = {};
  for (let n = 0; n < count; n++) {
    Object.defineProperty(object, `k${n}`, {
      enumerable: true,
      get: () => {
        reads.count++;
        return "x".repeat(100);
      },
    });
  }
  return { object, reads };
}

describe("console breadcrumbs normalize before they encode (J2, J9)", () => {
  const only = { console: ["error"], fetch: false, xhr: false, navigation: false, clicks: false };

  test("the values of sensitive keys get [Filtered]", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { client, sent } = installed(only as Record<string, unknown>);
    console.error("login failed", { password: "hunter2", user: { api_key: "k-1" }, id: 7 });
    client.captureMessage("x");
    const [event] = await sentEvents(client, sent);
    expect(event.breadcrumbs?.[0]?.message).toBe(
      'login failed {"password":"[Filtered]","user":{"api_key":"[Filtered]"},"id":7}',
    );
  });

  test("scrub: false keeps the values", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const made = makeClient({ breadcrumbs: only as never, scrub: false });
    made.client.install();
    close = () => made.client.close(0);
    console.error({ password: "hunter2" });
    made.client.captureMessage("x");
    const [event] = await sentEvents(made.client, made.sent);
    expect(event.breadcrumbs?.[0]?.message).toBe('{"password":"hunter2"}');
  });

  test("a large argument is cut before the SDK encodes it", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { client } = installed(only as Record<string, unknown>);
    const { object, reads } = wide(10_000);
    console.error(object);
    expect(reads.count).toBeLessThanOrEqual(100);
    expect(client).toBeDefined();
  });
});

describe("the wrappers of other code", () => {
  const targets = [
    ["fetch", globalThis, "fetch"],
    ["console", console, "warn"],
    ["XMLHttpRequest", XMLHttpRequest.prototype, "open"],
    ["history", history, "pushState"],
  ] as const;

  test.each(targets)("close and a second init keep a later wrapper of %s", (_, object, name) => {
    const target = object as unknown as Record<string, (...args: unknown[]) => unknown>;
    const native = target[name];
    const base = vi.fn();
    target[name] = base;
    try {
      const first = makeClient({ breadcrumbs: { console: true } }).client;
      first.install();
      const below = target[name];
      const theirs = vi.fn(function (this: unknown, ...args: unknown[]) {
        return below!.apply(this, args);
      });
      target[name] = theirs;
      const add = vi.spyOn(first, "addBreadcrumb");
      void first.close(0);
      expect(target[name]).toBe(theirs);

      const second = makeClient({ breadcrumbs: { console: true } }).client;
      second.install();
      target[name]!.call(name === "open" ? new XMLHttpRequest() : object, "GET", "/a");
      expect(theirs).toHaveBeenCalledTimes(1);
      expect(base).toHaveBeenCalledTimes(1);
      expect(base).toHaveBeenCalledWith("GET", "/a");
      expect(add).not.toHaveBeenCalled();
      void second.close(0);
      expect(target[name]).toBe(theirs);
    } finally {
      target[name] = native!;
    }
  });
});

describe("the frames of the SDK", () => {
  test.each([
    ["Chrome", "    at window.mothtrapWrapper (https://a.example/m.js:2:9)", true],
    ["Chrome, strict", "    at mothtrapWrapper (https://a.example/m.js:2:9)", true],
    ["Chrome, history", "    at History.mothtrapWrapper [as pushState] (https://a/m.js:2:9)", true],
    ["Firefox", "mothtrapWrapper@https://a.example/m.js:2:9", true],
    ["Safari", "mothtrapWrapper@https://a.example/m.js:2:9", true],
    ["a function of the app", "    at mothtrapWrapperTest (https://a.example/m.js:2:9)", false],
  ])("the stack text of a wrapper: %s", (_, line, wrapper) => {
    const [frame] = parseStack(`Error: x\n${line}`);
    expect(isWrapper(frame!)).toBe(wrapper);
  });

  test("a wrapper has no frame in an event, and the URL filters look at the app", async () => {
    const native = globalThis.fetch;
    const push = history.pushState;
    globalThis.fetch = (() => {
      throw new TypeError("Failed to fetch");
    }) as typeof fetch;
    history.pushState = () => {
      throw new Error("SecurityError");
    };
    try {
      const { client, sent } = installed({ console: false });
      const allowed = makeClient({ allowUrls: ["breadcrumbs.test"] });
      for (const run of [() => fetch("/api"), () => history.pushState({}, "", "/x")]) {
        try {
          run();
        } catch (error) {
          // The test function that replaces the native function is not there in a browser.
          const lines = (error as Error).stack!.split("\n");
          (error as Error).stack = [lines[0], ...lines.slice(2)].join("\n");
          expect(lines[2]).toContain("breadcrumbs.ts");
          client.captureException(error);
          allowed.client.captureException(error);
        }
      }
      const events = await sentEvents(client, sent);
      expect(events).toHaveLength(2);
      for (const event of events) {
        const files = event.exceptions![0]!.frames!.map((frame) => frame.file);
        expect(files[0]).toContain("breadcrumbs.test.ts");
        expect(files.join()).not.toContain("src/breadcrumbs.ts");
      }
      expect(await sentEvents(allowed.client, allowed.sent)).toHaveLength(2);
    } finally {
      await close?.();
      close = undefined;
      globalThis.fetch = native;
      history.pushState = push;
    }
  });

  test("the start of the SDK calls no function of the app", () => {
    const calls = [vi.spyOn(console, "warn"), vi.spyOn(history, "pushState")];
    const { client } = installed({});
    expect(client).toBeDefined();
    for (const call of calls) expect(call).not.toHaveBeenCalled();
  });
});

describe("a page with read-only globals", () => {
  const targets: [string, () => [object, string]][] = [
    ["console.warn", () => [console, "warn"]],
    ["fetch", () => [globalThis, "fetch"]],
    ["XMLHttpRequest", () => [XMLHttpRequest.prototype, "open"]],
    ["history", () => [history, "pushState"]],
  ];
  test.each(targets)("%s does not stop the other parts", async (_, find) => {
    const [target, name] = find();
    const before = Object.getOwnPropertyDescriptor(target, name);
    const original = (target as Record<string, unknown>)[name];
    Object.defineProperty(target, name, {
      configurable: true,
      get: () => original,
    });
    try {
      const { client, sent } = installed({});
      const button = document.body.appendChild(document.createElement("button"));
      button.click();
      button.remove();
      client.captureMessage("x");
      const [event] = await sentEvents(client, sent);
      expect(event.breadcrumbs).toMatchObject([
        { category: "ui.click", message: "html > body > button" },
      ]);
      expect((target as Record<string, unknown>)[name]).toBe(original);
      await client.close(0);
    } finally {
      delete (target as Record<string, unknown>)[name];
      if (before) Object.defineProperty(target, name, before);
    }
  });

  test("a global that becomes read-only later does not stop close", async () => {
    const { client } = installed({});
    const patched = console.warn;
    Object.defineProperty(console, "warn", { configurable: true, get: () => patched });
    await expect(client.close(0)).resolves.toBe(true);
    Object.defineProperty(console, "warn", { configurable: true, writable: true, value: patched });
  });
});

test("a form with a field that has the name of a DOM property", async () => {
  const { client, sent } = installed({ console: false });
  const faults = vi.fn((event: ErrorEvent) => event.preventDefault());
  addEventListener("error", faults);
  for (const name of ["id", "tagName", "className", "parentElement", "nodeType", "getAttribute"]) {
    document.body.innerHTML = `<form id="pay"><input name="${name}"></form>`;
    // jsdom does not put a field over a property of the element, as a browser does.
    const form = document.querySelector("form")!;
    Object.defineProperty(form, name, { value: form.querySelector("input") });
    form.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  }
  document.body.innerHTML = "";
  removeEventListener("error", faults);
  expect(faults).not.toHaveBeenCalled();
  client.captureMessage("x");
  const [event] = await sentEvents(client, sent);
  const messages = event.breadcrumbs!.map((crumb) => crumb.message);
  expect(messages.slice(0, 4)).toEqual(["form#pay", "form#pay", "form#pay", "form#pay"]);
  expect(JSON.stringify(messages)).not.toContain("object");
});
