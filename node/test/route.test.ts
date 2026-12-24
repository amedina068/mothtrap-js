import { createServer, type Server } from "node:http";
import { createRequire } from "node:module";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, test } from "vitest";
import * as Mothtrap from "../src/index";
import { routeName } from "../src/route";
import { fakeFetch, KEYS } from "./helpers";

const require = createRequire(import.meta.url);
let server: Server | undefined;

afterEach(async () => {
  await Mothtrap.close(0);
  await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()));
  server = undefined;
});

/** Sends a GET request to an Express app for each path, and returns the transactions. */
async function transactions(build: (express: any) => any, name: string, paths: string[]) {
  const { fetch: send, sent } = fakeFetch();
  Mothtrap.init({
    url: "https://errors.example.com",
    key: KEYS.server,
    fetch: send,
    globalHandlers: false,
  });
  const app = build(require(name));
  app.use(Mothtrap.errorHandler());
  app.use((_error: unknown, _req: unknown, res: any, _next: unknown) => res.status(500).end());
  server = createServer(Mothtrap.wrapRequestHandler(app));
  await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", resolve));
  for (const path of paths) {
    await (await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}${path}`)).text();
  }
  await Mothtrap.flush(1000);
  return sent.flatMap((request) => request.batch.items.map((item) => item.data.transaction));
}

const fail = (req: { originalUrl: string }): never => {
  throw new Error(req.originalUrl);
};

describe.each(["express", "express4"])("the transaction with %s", (name) => {
  const run = (build: (express: any) => any, ...paths: string[]) =>
    transactions(build, name, paths);
  /** An app with one route in a router at this mount path. */
  const mounted = (mount: unknown, route: unknown) => (express: any) => {
    const router = express.Router();
    router.get(route, fail);
    return express().use(mount, router);
  };

  test("a route of the app, and the first path", async () => {
    const build = (express: any) => express().get("/orders/:id", fail).get("/", fail);
    expect(await run(build, "/orders/7?a=1", "/")).toEqual(["GET /orders/:id", "GET /"]);
  });

  test("setTransaction wins", async () => {
    const build = (express: any) =>
      express().get("/orders/:id", (_req: unknown, res: any) => {
        Mothtrap.captureMessage("one");
        Mothtrap.setTransaction("my name");
        Mothtrap.captureMessage("two");
        res.end();
      });
    expect(await run(build, "/orders/7")).toEqual(["GET /orders/:id", "my name"]);
  });

  test("a route in a router", async () => {
    expect(await run(mounted("/orders", "/:id"), "/orders/7")).toEqual(["GET /orders/:id"]);
    await Mothtrap.close(0);
    expect(await run(mounted("/orders", "/"), "/orders", "/orders/")).toEqual([
      "GET /orders",
      "GET /orders",
    ]);
  });

  test("a mount path with a parameter gives its template, not the value", async () => {
    const paths = ["/shops/ana%40example.com/items/3", "/shops/shops/items/shops"];
    const name = "GET /shops/:shop/items/:id";
    expect(await run(mounted("/shops/:shop", "/items/:id"), ...paths)).toEqual([name, name]);
  });

  test("two parameters with one value keep their order", async () => {
    expect(await run(mounted("/:a/:b", "/x"), "/7/7/x")).toEqual(["GET /:a/:b/x"]);
  });

  test("routers in routers, and one router with two mount paths", async () => {
    const build = (express: any) => {
      const items = express.Router().get("/:id", fail);
      const shop = express.Router().use("/items", items);
      return express()
        .use(express.Router().get("/other", fail))
        .use("/shops/:shop", shop)
        .use("/admin", express.Router().use(shop));
    };
    expect(await run(build, "/shops/9/items/3", "/admin/items/3")).toEqual([
      "GET /shops/:shop/items/:id",
      "GET /admin/items/:id",
    ]);
  });

  test("an app in an app", async () => {
    const build = (express: any) => {
      const sub = express();
      sub.get("/a", (_req: unknown, res: any) => {
        Mothtrap.captureMessage("a");
        res.end();
      });
      sub.use("/shops/:shop", express.Router().get("/b", sendB));
      return express().use("/:tenant", sub);
    };
    const sendB = (_req: unknown, res: any) => {
      Mothtrap.captureMessage("b");
      res.end();
    };
    expect(await run(build, "/acme/a", "/acme/shops/9/b")).toEqual([
      "GET /:tenant/a",
      "GET /:tenant/shops/:shop/b",
    ]);
  });

  test("a route with an optional part or a wildcard", async () => {
    const [optional, wildcard] = name === "express" ? ["{/:id}", "/f/*rest"] : ["/:id?", "/f/*"];
    const build = (express: any) =>
      express()
        .use("/api/orders", express.Router().get(optional, fail))
        .use("/api/files", express.Router().get(wildcard, fail));
    expect(await run(build, "/api/orders/7", "/api/files/f/a/b")).toEqual([
      `GET /api/orders${optional}`,
      `GET /api/files${wildcard}`,
    ]);
  });

  const send = (_req: unknown, res: any) => {
    Mothtrap.captureMessage("sent");
    res.end();
  };

  test.each([
    ["a part with fixed text and a value", "/shop-:shop", "/shop-9/items/3"],
    ["a regular expression", /^\/shop\/\w+/, "/shop/ana/items/3"],
    ["a regular expression with a group", /^\/shop\/(\w+)/, "/shop/ana/items/3"],
  ])("a mount path that is %s gives no name in Express 4", async (_, mount, path) => {
    const [transaction] = await run(mounted(mount, "/items/:id"), path);
    // Express 5.3 and later keep the text of the mount path.
    const known = name === "express" && typeof mount === "string";
    expect(transaction).toBe(known ? "GET /shop-:shop/items/:id" : undefined);
  });

  test("a route that is not the one that runs gives no name", async () => {
    const build = (express: any) =>
      express()
        .get("/skip/:x", (_req: unknown, _res: unknown, next: () => void) => next())
        .use("/skip", send);
    expect(await run(build, "/skip/1")).toEqual([undefined]);
  });

  test("an app in a router gives no name", async () => {
    const build = (express: any) => {
      const sub = express()
        .get("/x/:id", send)
        .get(name === "express" ? "/*all" : "/*", send);
      return express().use(express.Router().use("/r/:tenant", sub));
    };
    expect(await run(build, "/r/acme/x/1", "/r/acme/y")).toEqual([undefined, undefined]);
  });

  test("an app that changes the URL gives no name", async () => {
    const build = (express: any) =>
      express()
        .use((req: any, _res: unknown, next: () => void) => {
          req.url = "/orders/7";
          next();
        })
        .use("/orders", express.Router().get("/:id", fail));
    expect(await run(build, "/secret/7")).toEqual([undefined]);
  });

  test("a regular expression or a list of paths gives no name", async () => {
    const build = (express: any) => express().get(/files/, fail).get(["/a", "/b"], fail);
    expect(await run(build, "/files/a", "/b")).toEqual([undefined, undefined]);
  });

  test("an event after the response has the template", async () => {
    const build = (express: any) => {
      const router = express.Router().get("/items/:id", (_req: unknown, res: any) => {
        res.end();
        res.on("close", () => setTimeout(() => Mothtrap.captureMessage("late"), 5));
      });
      return express()
        .use("/shops/:shop", router)
        .get("/wait", (_req: unknown, res: any) => {
          setTimeout(() => res.end(), 50);
        });
    };
    expect(await run(build, "/shops/9/items/3", "/wait")).toEqual(["GET /shops/:shop/items/:id"]);
  });
});

describe("the route of a request", () => {
  test("a request with no app of Express has no name", () => {
    const request = { method: "get", headers: {}, originalUrl: "/shops/9/3" };
    expect(routeName({ ...request, route: { path: "/:id" } })).toBeUndefined();
    expect(routeName(request)).toBeUndefined();
  });
});

describe("the mount path in older versions of Express", () => {
  /** The name of a request to an app with one router, after a change of each layer. */
  const named = (name: string, mount: string, path: string, change: (layer: any) => void) => {
    const express = require(name);
    const router = express.Router().get("/items/:id", fail);
    const app = express().use(mount, router);
    for (const layer of (app._router ?? app.router).stack) change(layer);
    const { route } = router.stack[0];
    return routeName({ method: "GET", headers: {}, originalUrl: path, route, app });
  };
  // Before 5.3, a layer has no text of its path.
  const before53 = (layer: any) => {
    layer.rawPath = undefined;
  };

  test.each([
    ["/shops/:shop", "/shops/9/items/3", "GET /shops/:shop/items/:id"],
    ["/shops/:shop", "/shops/shops/items/3", "GET /shops/:shop/items/:id"],
    ["/shops/:shop", "/shops/a%20b/items/3", "GET /shops/:shop/items/:id"],
    ["/:a/:b", "/x/x/items/3", "GET /:a/:b/items/:id"],
    // The name can be in the wrong place here, so there is no name.
    ["/:a/shop", "/shop/shop/items/3", undefined],
    ["/shop-:s", "/shop-9/items/3", undefined],
    ["/shop-:s/9", "/shop-9/9/items/3", undefined],
  ])("Express 5.0: %s with %s", (mount, path, expected) => {
    expect(named("express", mount, path, before53)).toBe(expected);
  });

  test("Express 4.18 has another form of the pattern", () => {
    const before420 = (layer: any) => {
      if (layer.keys.length === 0) return;
      layer.regexp = /^\/shops\/(?:([^/]+?))\/?(?=\/|$)/i;
    };
    expect(named("express4", "/shops/:shop", "/shops/9/items/3", before420)).toBe(
      "GET /shops/:shop/items/:id",
    );
  });
});
