import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { findSettings, type MothtrapOptions } from "../src/settings";

let home: string;
let app: string;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "mothtrap-home-"));
  app = join(home, "code", "shop", "frontend");
  mkdirSync(app, { recursive: true });
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

type Env = Record<string, string>;
const find = (options: MothtrapOptions, appEnv: Env = {}, env: Env = {}) =>
  findSettings(options, app, appEnv, { HOME: home, APPDATA: join(home, ".config"), ...env });

function login(content: string, folder = join(home, ".config")) {
  mkdirSync(join(folder, "mothtrap"), { recursive: true });
  writeFileSync(join(folder, "mothtrap", "config.toml"), content);
}
const projectFile = (content: string) =>
  writeFileSync(join(home, "code", "shop", ".mothtrap.json"), content);

test("reads the login of the CLI and the project file of a parent folder", () => {
  login('# The login\nurl = "https://errors.example.com/"\ntoken = "7|from-login"\n');
  projectFile('{"url": "https://errors.example.com", "project": "shop"}');
  expect(find({})).toEqual({
    url: "https://errors.example.com",
    token: "7|from-login",
    login: true,
    project: "shop",
  });
  projectFile('{"project": 12}');
  expect(find({}).project).toBe("12");
});

test("reads the login file from the folder of the env, with the two kinds of TOML text", () => {
  const windows = process.platform === "win32";
  const name = windows ? "APPDATA" : "XDG_CONFIG_HOME";
  login('url=\'https://a.example.com\' # one\ntoken = "7|a\\"b"\n', join(home, "xdg"));
  expect(find({}, {}, { [name]: join(home, "xdg") })).toMatchObject({
    url: "https://a.example.com",
    token: '7|a"b',
  });
  // A relative path is not valid. Windows has no XDG_CONFIG_HOME.
  if (!windows)
    expect(() => find({}, {}, { XDG_CONFIG_HOME: "xdg" })).toThrow("There is no login.");
});

test("an option is first, then the env, then the files", () => {
  login('url = "https://login.example.com"\ntoken = "7|login"\n');
  projectFile('{"url": "https://file.example.com", "project": "file"}');
  const env = {
    MOTHTRAP_URL: "https://env.example.com",
    MOTHTRAP_TOKEN: "7|env",
    MOTHTRAP_PROJECT: "env",
  };
  expect(find({}, env)).toEqual({
    url: "https://env.example.com",
    token: "7|env",
    login: false,
    project: "env",
  });
  expect(
    find({ url: "http://option.example.com:8080/", token: "7|option", project: 3 }, env),
  ).toEqual({
    url: "http://option.example.com:8080",
    token: "7|option",
    login: false,
    project: "3",
  });
});

test("the token of the login goes only to the server of the login", () => {
  login('url = "https://login.example.com"\ntoken = "7|login-token"\n');
  const text =
    "Your login is for https://login.example.com, and this app uses https://other.example.com. Run: npx @mothtrap/cli auth login --url https://other.example.com";
  expect(() => find({}, { MOTHTRAP_URL: "https://other.example.com" })).toThrow(text);
  expect(() => find({ url: "https://other.example.com" })).toThrow(text);
  projectFile('{"url": "https://other.example.com"}');
  expect(() => find({})).toThrow(text);
});

test("a token of the env does not go to a URL that only the project file has", () => {
  const env = { MOTHTRAP_TOKEN: "7|env-token" };
  projectFile('{"url": "https://file.example.com", "project": "shop"}');
  const alone =
    ".mothtrap.json has the URL https://file.example.com, and you have no login for it. To send your token there, set MOTHTRAP_URL=https://file.example.com.";
  expect(() => find({}, env)).toThrow(alone);
  expect(() => find({ token: "7|env-token" })).toThrow(alone);
  expect(() => find({}, env, { CI: "true" })).toThrow(
    "Set MOTHTRAP_URL and MOTHTRAP_TOKEN in the env of this build.",
  );

  login('url = "https://login.example.com"\ntoken = "7|login"\n');
  expect(() => find({}, env)).toThrow(
    ".mothtrap.json has the URL https://file.example.com, and your login is for https://login.example.com. To send your token there, set MOTHTRAP_URL=https://file.example.com.",
  );

  // The person trusts the server of the login, and the URL of the env.
  login('url = "https://file.example.com/"\ntoken = "7|login"\n');
  expect(find({}, env)).toMatchObject({ url: "https://file.example.com", token: "7|env-token" });
  login('url = "https://login.example.com"\ntoken = "7|login"\n');
  const both = { ...env, MOTHTRAP_URL: "https://file.example.com" };
  expect(find({}, both)).toMatchObject({ url: "https://file.example.com", token: "7|env-token" });
});

test("never uses a token of the project file", () => {
  projectFile('{"url": "https://errors.example.com", "token": "7|shared", "project": "shop"}');
  expect(() => find({})).toThrow(
    "There is no login. Run: npx @mothtrap/cli auth login --url https://errors.example.com",
  );
});

test("tells what to do with no login", () => {
  expect(() => find({})).toThrow("There is no login. Run: npx @mothtrap/cli auth login");
  expect(() => find({}, {}, { CI: "true" })).toThrow(
    "Set MOTHTRAP_URL and MOTHTRAP_TOKEN in the env of this build.",
  );
});

test("refuses a value that is not correct", () => {
  for (const url of [
    "errors.example.com",
    "ftp://errors.example.com",
    "https://user:secret@errors.example.com",
    "https://errors.example.com?a=1",
    "https://errors.example.com#a",
  ])
    expect(() => find({ url, token: "7|a" })).toThrow(
      "The URL of the Mothtrap server is not valid. Use a URL such as https://errors.example.com.",
    );
  projectFile("{");
  expect(() => find({})).toThrow(/\.mothtrap\.json is not a JSON object\. Correct the file\.$/);
});

test("reads process.env by default", () => {
  vi.stubEnv("HOME", home);
  vi.stubEnv("XDG_CONFIG_HOME", undefined);
  vi.stubEnv("APPDATA", join(home, ".config"));
  login('url = "https://errors.example.com"\ntoken = "7|abc"\n');
  expect(findSettings({}, app, {}).login).toBe(true);
});
