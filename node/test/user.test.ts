// The user that the SDK finds on a request, and the user that the app gives.
import { AsyncLocalStorage } from "node:async_hooks";
import { createServer, type RequestListener, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { setTimeout as sleep } from "node:timers/promises";
import { afterEach, describe, expect, test, vi } from "vitest";
import { NO_SCOPE } from "../src/fault";
import * as Mothtrap from "../src/index";
import type { RequestLike } from "../src/request";
import type { MothtrapEvent, NodeOptions } from "../src/types";
import { fakeFetch, KEYS, makeClient, type Sent, sentEvents } from "./helpers";

let server: Server | undefined;
afterEach(async () => {
  await Mothtrap.close(0);
  server?.close();
  server = undefined;
});

function start(options: NodeOptions = {}): Sent[] {
  const { fetch, sent } = fakeFetch();
  Mothtrap.init({
    ...{ url: "https://errors.example.com", key: KEYS.server, fetch, globalHandlers: false },
    ...{ sendUserIp: false, ...options },
  });
  return sent;
}

async function listen(listener: RequestListener): Promise<string> {
  server = createServer(listener);
  await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", resolve));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

async function users(sent: Sent[]): Promise<Record<string, MothtrapEvent["user"]>> {
  await Mothtrap.flush(2000);
  const all = sent.flatMap((request) => request.batch.items.map((item) => item.data));
  return Object.fromEntries(all.map((event) => [event.message!.formatted, event.user]));
}

const record = {
  ...{ id: 7, email: "a@b.c", username: "ana", name: "Ana", phone: "555", password: "x" },
};

describe("the user that the SDK finds on the request", () => {
  const capture = async (user: unknown, options: NodeOptions = {}, run?: () => void) => {
    // The address has its own tests.
    const { client, sent } = makeClient({ sendUserIp: false, ...options });
    const request = { headers: {}, socket: { remoteAddress: "10.0.0.7" }, user };
    client.captureRequest(request as RequestLike, () => {
      run?.call(client);
      client.captureMessage("x");
    });
    return (await sentEvents(client, sent))[0]?.user;
  };

  test("gives only its id", async () => {
    expect(await capture(record)).toEqual({ id: "7" });
    class Account {
      id = "u-1";
      email = "a@b.c";
    }
    expect(await capture(new Account())).toEqual({ id: "u-1" });
  });
  test.each([
    [{ sendUserEmail: true }, { email: "a@b.c" }],
    [{ sendUserName: true }, { username: "ana", name: "Ana" }],
    [{ sendUserIp: true }, { ip_address: "10.0.0.7" }],
  ])("%o adds its fields", async (options, fields) => {
    expect(await capture(record, options)).toEqual({ id: "7", ...fields });
  });
  test("the user of the app wins, also when it has fewer fields", async () => {
    const options = { sendUserEmail: true, sendUserName: true };
    const own = await capture(record, options, function (this: Mothtrap.NodeClient) {
      this.setUser({ id: 8, plan: "pro" });
    } as () => void);
    expect(own).toEqual({ id: "8", data: { plan: "pro" } });
    const none = await capture(record, options, function (this: Mothtrap.NodeClient) {
      this.setUser(null);
    } as () => void);
    expect(none).toBeUndefined();
  });
  test("an email address or a secret as the id does not go out", async () => {
    const email = "ana@example.com";
    for (const id of [email, "ana%40example.com", "sk_live_0123456789abcdef", "https://x@h.test/"])
      expect(await capture({ id }), id).toBeUndefined();
    expect(await capture({ id: email }, { sendUserEmail: true })).toEqual({ id: email });
    expect(await capture({ id: "token=hunter2" }, { sendUserEmail: true })).toBeUndefined();
    // The app gave this id, so it stays.
    const given = await capture({ id: 1 }, {}, function (this: Mothtrap.NodeClient) {
      this.setUser({ id: email });
    } as () => void);
    expect(given).toEqual({ id: email });
    // The digits of an id can be the digits of a card number.
    expect(await capture({ id: "4242424242424242" })).toEqual({ id: "4242424242424242" });
  });
  test("debug tells one time that the id is not plain, for example in Mongoose", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const { client } = makeClient({ debug: true });
    class Document {
      get id() {
        throw new Error("The SDK ran the code of the app.");
      }
    }
    for (const user of [undefined, new Document(), new Document()])
      client.captureRequest({ headers: {}, user } as RequestLike, () => client.captureMessage("x"));
    const lines = log.mock.calls.map(([line]) => String(line));
    log.mockRestore();
    expect(lines.filter((line) => line.includes("plain id"))).toEqual([
      "[mothtrap] debug: req.user has no plain id that the SDK can send. Call setUser({ id: String(req.user.id) }).",
    ]);
  });
  test("the address of the request goes out by default, also with no user", async () => {
    const address = async (request: object, options: NodeOptions = {}, run?: () => void) => {
      const { client, sent } = makeClient(options);
      client.captureMessage("no request");
      client.captureRequest({ headers: {}, ...request } as RequestLike, () => {
        run?.call(client);
        client.captureMessage("x");
      });
      const [outside, event] = await sentEvents(client, sent);
      // A job has no request, so it has no address.
      expect(outside?.user).toBeUndefined();
      return event;
    };
    const socket = { remoteAddress: "10.0.0.7" };
    expect((await address({ socket }))?.user).toEqual({ ip_address: "10.0.0.7" });
    expect((await address({ socket, user: record }))?.user).toEqual({
      ...{ id: "7", ip_address: "10.0.0.7" },
    });
    // Express gives the address of the client behind a proxy that the app trusts.
    expect((await address({ socket, ip: "203.0.113.9" }))?.user).toEqual({
      ip_address: "203.0.113.9",
    });
    for (const sendUserIp of [undefined, true])
      expect((await address({ socket }, { sendUserIp } as NodeOptions))?.user).toEqual({
        ip_address: "10.0.0.7",
      });
    expect((await address({ socket }, { sendUserIp: false }))?.user).toBeUndefined();
    const removed = await address({ socket, user: record }, {}, function (
      this: Mothtrap.NodeClient,
    ) {
      this.setUser(null);
    } as () => void);
    expect(removed?.user).toEqual({ ip_address: "10.0.0.7" });
    const logout = await address({ socket, user: record }, {}, function (
      this: Mothtrap.NodeClient,
    ) {
      this.setUser({ id: 8, ip_address: "1.2.3.4" });
      this.setUser(null);
    } as () => void);
    expect(logout?.user).toEqual({ ip_address: "10.0.0.7" });
    // Any client can write this header.
    const headers = { "x-forwarded-for": "203.0.113.66" };
    for (const sendUserIp of [true, false])
      expect(JSON.stringify(await address({ socket, headers }, { sendUserIp }))).not.toContain(
        "203.0.113.66",
      );
    const named = await address({ socket, headers }, { requestHeaders: ["X-Forwarded-For"] });
    expect(named?.request?.headers).toEqual({ "X-Forwarded-For": "203.0.113.66" });
    for (const ip of ["unknown", "<script>", "", 7])
      expect((await address({ socket, ip }))?.user).toBeUndefined();
    // The function "trust proxy" of the app can throw. The event goes out.
    const broken = Object.defineProperty({ headers: {} }, "ip", {
      ...{ enumerable: true, configurable: true },
      get: () => {
        throw new Error("trust proxy");
      },
    });
    const { client, sent } = makeClient();
    client.captureRequest(broken as RequestLike, () => client.captureMessage("x"));
    expect((await sentEvents(client, sent))[0]).not.toHaveProperty("user");
  });
  test("ip_address of the app wins over the address of the request", async () => {
    const own = await capture(record, { sendUserIp: true }, function (this: Mothtrap.NodeClient) {
      this.setUser({ id: 8, ip_address: "1.2.3.4" });
    } as () => void);
    expect(own).toEqual({ id: "8", ip_address: "1.2.3.4" });
  });
  test("a user with no plain id gives no user, and no code of the app runs", async () => {
    const run = vi.fn(() => 7);
    const getter = Object.defineProperty({}, "id", { get: run });
    const proxy = new Proxy({ id: 7 }, { get: run, getOwnPropertyDescriptor: run as never });
    for (const user of [undefined, null, "ana", 7, {}, { id: null }, { id: {} }, getter, proxy])
      expect(await capture(user)).toBeUndefined();
    expect(run).not.toHaveBeenCalled();
    const { client, sent } = makeClient();
    const request = Object.defineProperty({ headers: {} }, "user", { get: run });
    client.captureRequest(request, () => client.captureMessage("x"));
    expect((await sentEvents(client, sent))[0]).not.toHaveProperty("user");
    expect(run).not.toHaveBeenCalled();
  });
});

// Some versions of Node, for example 22.21, give a request its scope only with the wrapper.
describe.each(NO_SCOPE ? ["wrapped"] : ["automatic", "wrapped"])(
  "%s requests at the same time",
  (kind) => {
    const serve = (listener: RequestListener) =>
      listen(kind === "wrapped" ? Mothtrap.wrapRequestHandler(listener) : listener);

    /** /found-n has req.user, /given-n calls setUser, and /none-n has no user. */
    const app: RequestListener = async (req, res) => {
      const name = req.url!.slice(1);
      await sleep(Math.random() * 10);
      if (name.startsWith("found"))
        Object.assign(req, { user: { id: name, email: `${name}@b.c` } });
      if (name.startsWith("given")) Mothtrap.setUser({ id: name, email: `${name}@b.c` });
      await sleep(Math.random() * 10);
      Mothtrap.captureMessage(name);
      res.end(name);
      await sleep(5);
      Mothtrap.captureMessage(`${name} late`);
    };

    test("40 requests never mix their users, also after the response", async () => {
      const sent = start({ sendUserEmail: true });
      const url = await serve(app);
      const names = ["found", "given", "none", "found"].flatMap((kind, at) =>
        Array.from({ length: 10 }, (_, i) => `${kind}-${at}${i}`),
      );
      await Promise.all(
        names.map((name) => fetch(`${url}/${name}`).then((answer) => answer.text())),
      );
      await sleep(30);
      const all = await users(sent);
      for (const name of names) {
        const user = name.startsWith("none") ? undefined : { id: name, email: `${name}@b.c` };
        expect(all[name], name).toEqual(user);
        expect(all[`${name} late`], name).toEqual(user);
      }
    });
    test("each request has its own address", async () => {
      const sent = start({ sendUserIp: true });
      const url = await serve(async (req, res) => {
        const number = req.url!.slice(1);
        Object.assign(req, { ip: `10.0.0.${number}` });
        await sleep(Math.random() * 10);
        Mothtrap.captureMessage(number);
        res.end();
        await sleep(5);
        Mothtrap.captureMessage(`${number} late`);
      });
      const names = Array.from({ length: 30 }, (_, i) => `${i}`);
      await Promise.all(
        names.map((name) => fetch(`${url}/${name}`).then((answer) => answer.text())),
      );
      await sleep(30);
      const all = await users(sent);
      for (const name of names)
        for (const event of [name, `${name} late`])
          expect(all[event], event).toEqual({ ip_address: `10.0.0.${name}` });
    });
    test("setUser(null) applies to its own request only", async () => {
      const sent = start();
      Mothtrap.setUser(null);
      const url = await serve(async (req, res) => {
        const name = req.url!.slice(1);
        Object.assign(req, { user: { id: name } });
        if (name === "out") Mothtrap.setUser(null);
        await sleep(10);
        Mothtrap.captureMessage(name);
        res.end();
      });
      await Promise.all(["in", "out", "other"].map((name) => fetch(`${url}/${name}`)));
      expect(await users(sent)).toEqual({
        in: { id: "in" },
        other: { id: "other" },
        out: undefined,
      });
    });
    test("work that starts outside of the request has no data of the request", async () => {
      // The README has this code.
      const outside = AsyncLocalStorage.snapshot();
      const sent = start({ sendUserIp: true });
      const url = await serve((_req, res) => {
        Mothtrap.setUser({ id: "ana" });
        setTimeout(() => Mothtrap.captureMessage("inside"), 5);
        outside(() =>
          setTimeout(
            () =>
              Mothtrap.withScope(() => {
                Mothtrap.setTag("job", "clean");
                Mothtrap.captureMessage("outside");
              }),
            5,
          ),
        );
        res.end();
      });
      await fetch(`${url}/orders`);
      await sleep(40);
      await Mothtrap.flush(2000);
      const all = sent.flatMap((request) => request.batch.items.map((item) => item.data));
      const [inside, job] = ["inside", "outside"].map((name) =>
        all.find((event) => event.message?.formatted === name),
      );
      expect(inside?.user).toEqual({ id: "ana", ip_address: "127.0.0.1" });
      expect(inside?.request?.url).toContain("/orders");
      expect(job?.tags).toEqual({ job: "clean" });
      expect(job).not.toHaveProperty("user");
      expect(job).not.toHaveProperty("request");
    });
    test("parallel jobs with withScope never mix their users", async () => {
      const sent = start();
      const names = Array.from({ length: 20 }, (_, i) => `job-${i}`);
      await Promise.all(
        names.map((name) =>
          Mothtrap.withScope(async () => {
            Mothtrap.setUser({ id: name, name });
            await sleep(Math.random() * 10);
            Mothtrap.captureMessage(name);
          }),
        ),
      );
      Mothtrap.captureMessage("after");
      const all = await users(sent);
      for (const name of names) expect(all[name]).toEqual({ id: name, name });
      expect(all.after).toBeUndefined();
    });
  },
);
