/**
 * Crafter Signals: who may ask, from where, and what actually goes over the wire.
 *
 * Runs against a server on localhost, so it needs no token and notifies nobody. What it cannot
 * prove is that the real API still has this shape.
 *
 *   npm run signals-check
 */
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

type Seen = { method: string; url: string; key?: string; auth?: string; body: string };
const seen: Seen[] = [];
let drop = 0;
let status = 200;
let garbled = false;

const signal = (over: Record<string, unknown> = {}) => ({
  id: "sig_aaaaaa111111",
  authorHandle: "beto",
  toTarget: "ana",
  ask: "do",
  title: "Review",
  body: null,
  dueAt: "2099-01-02T19:00:00.000Z",
  ownerHandle: null,
  effectiveStatus: "open",
  waUrl: "https://wa.me/15550001111",
  ...over,
});

const server = createServer((req, res) => {
  let body = "";
  req.on("data", (c) => (body += c));
  req.on("end", () => {
    seen.push({
      method: req.method ?? "",
      url: req.url ?? "",
      key: req.headers["idempotency-key"] as string | undefined,
      auth: req.headers.authorization,
      body,
    });
    if (drop > 0) {
      drop--;
      req.socket.destroy();
      return;
    }
    // wapi, as it really behaves: the suffix is required, and only a LID it has met has a number.
    if (req.url?.startsWith("/api/")) {
      const path = decodeURIComponent(req.url);
      const data = path.endsWith("/pn-from-lid/777@lid")
        ? { pn: "15550001111:0@s.whatsapp.net" }
        : path.endsWith("/lid-from-pn/15550004444")
          ? { lid: "999@lid" }
          : null;
      res.writeHead(data ? 200 : 404, { "content-type": "application/json" });
      res.end(JSON.stringify(data ? { success: true, data } : { success: false, error: "unknown" }));
      return;
    }
    res.writeHead(status, { "content-type": "application/json" });
    const answer =
      status !== 200
        ? { error: { message: "nope" } }
        : garbled
          ? { something: "else" }
          : req.url === "/v1/signals/inbox"
            ? {
                viewer: { phoneE164: "+15550002222", email: "bot@example.com" },
                teToca: [],
                updates: [signal({ id: "sig_cccccc333333", ask: "update", dueAt: null })],
                abiertos: [signal({ id: "sig_bbbbbb222222", dueAt: "2099-05-01T00:00:00.000Z" }), signal()],
                esperando: [signal()],
              }
            : req.url === "/v1/signals/members"
              ? { members: [{ handle: "ana", active: true }, { handle: "gone", active: false }] }
              : { signal: signal(), participants: [{ handle: "ana", status: "pending" }] };
    res.end(JSON.stringify(answer));
  });
});
await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));

process.env.CRAFTER_API_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
process.env.BOT_TIMEZONE = "America/Lima";
delete process.env.CRAFTER_SIGNALS_TOKEN;
delete process.env.CRAFTER_SIGNALS_CHATS;
delete process.env.CRAFTER_SIGNALS_PEOPLE;

process.env.WAPI_BASE_URL = process.env.CRAFTER_API_URL;
process.env.WAPI_API_KEY = "test-wapi";

const signals = await import("../lib/signals.js");
const { wapi } = await import("../lib/wapi.js");

let failures = 0;
const check = (label: string, pass: boolean, detail = "") => {
  if (!pass) failures++;
  console.log(pass ? "  PASS" : "  FAIL", label, pass ? "" : detail);
};
const refusal = async (run: () => unknown): Promise<string> => {
  try {
    await run();
    return "";
  } catch (err) {
    return err instanceof signals.SignalsError ? err.message : `unexpected: ${String(err)}`;
  }
};

console.log("where and who");
const ROOM = "111@g.us";
process.env.CRAFTER_SIGNALS_CHATS = ROOM;
check("no token means nowhere, even in a named chat", !signals.availableIn(ROOM));
process.env.CRAFTER_SIGNALS_TOKEN = "test-token";
check("a named chat has it", signals.availableIn(ROOM));
check("another chat does not", !signals.availableIn("222@g.us"));
process.env.CRAFTER_SIGNALS_CHATS = "";
check("no chats named means nowhere", !signals.availableIn(ROOM));
check("nobody listed means nobody", signals.handleFor("15550001111") === null);
process.env.CRAFTER_SIGNALS_PEOPLE = "Ana:+1 555 000 1111, broken, :+15550003333";
check("a number matches however it was written", signals.handleFor("15550001111") === "ana");
check("a device suffix does not matter", signals.handleFor("15550001111:7@s.whatsapp.net") === "ana");
check("an unlisted number is nobody", signals.handleFor("15550009999") === null);
check("an entry without a handle is nobody", signals.handleFor("15550003333") === null);
check("an unresolved LID is nobody", signals.handleFor(null) === null);

process.env.CRAFTER_SIGNALS_PEOPLE += ", beto:+15550004444";
check("a LID reaches its handle", (await signals.identify("777:3@lid", wapi)) === "ana");
check("so does one wapi has not met, past a number that fails", (await signals.identify("999:1@lid", wapi)) === "beto");
check("an unregistered LID reaches nobody", (await signals.identify("888@lid", wapi)) === null);
check("a plain number still works", (await signals.identify("15550001111:2@s.whatsapp.net", wapi)) === "ana");
seen.length = 0;

console.log("the draft");
const now = new Date("2099-01-01T12:00:00Z");
const draft = { to: "@Ana", ask: "do" as const, title: " Review ", due: "2099-01-02T14:00:00-05:00", askedBy: "beto" };
const payload = signals.toPayload(draft, now);
check("a handle is a user in core", payload.toKind === "user" && payload.toTarget === "ana" && payload.scope === "core");
check("the offset is honoured", payload.dueAt === "2099-01-02T19:00:00.000Z", String(payload.dueAt));
check("the requester is named", payload.body.includes("@beto"));
check("core is the group", signals.toPayload({ ...draft, to: "core" }, now).toKind === "group");
for (const to of ["hack0", "research"]) {
  check(`${to} is refused here, not by a 400`, (await refusal(() => signals.toPayload({ ...draft, to }, now))).includes("only file for the Core"));
}
check("a name from Object.prototype is not a group", signals.toPayload({ ...draft, to: "constructor" }, now).toKind === "user");
check("an update takes no deadline", signals.toPayload({ ...draft, ask: "update" }, now).dueAt === null);
check("no deadline is refused", (await refusal(() => signals.toPayload({ ...draft, due: undefined }, now))).includes("deadline"));
check("no offset is refused", (await refusal(() => signals.toPayload({ ...draft, due: "2099-01-02T14:00:00" }, now))).includes("offset"));
check("a bare date is refused", (await refusal(() => signals.toPayload({ ...draft, due: "2099-01-02" }, now))).includes("offset"));
check("the past is refused", (await refusal(() => signals.toPayload({ ...draft, due: "2098-01-02T14:00:00Z" }, now))).includes("passed"));
check("a sentence is not a target", (await refusal(() => signals.toPayload({ ...draft, to: "ana and beto" }, now))).includes("handle"));

check("an empty list still says it is partial", signals.renderList([], "ana").includes("Never tell anybody"));

console.log("over the wire");
const all = await signals.open();
check("repeats collapse, soonest first", all.map((s) => s.id[4]).join("") === "abc", all.map((s) => s.id).join());
const text = signals.renderList(all, "ana") + signals.renderDetail(await signals.show("sig_aaaaaa111111"));
check("no phone number or email reaches the model", !/1555000|wa\.me|example\.com/.test(text + JSON.stringify(all)));
check("a full list says it is partial", text.includes("This is not everything"));
check("deadlines are in the bot's timezone", text.includes("14:00"), text);
check("the token is sent", seen.every((r) => r.auth === "Bearer test-token"));

const before = seen.length;
check("an id cannot walk the path", (await refusal(() => signals.show("../members"))).includes("not a signal id"));
check("and nothing was requested", seen.length === before);

await signals.create(draft, "MSG1");
const post = seen.at(-1)!;
check("the message id is the key", post.method === "POST" && post.key === "whatsapp:MSG1", post.key);

const posts = () => seen.filter((r) => r.method === "POST").length;
let count = posts();
check("an unknown handle is refused", (await refusal(() => signals.create({ ...draft, to: "zoe" }, "MSG2"))).includes("Nobody"));
check("an inactive member is refused", (await refusal(() => signals.create({ ...draft, to: "gone" }, "MSG2"))).includes("Nobody"));
check("neither was posted", posts() === count);

const toGroup = { ...draft, to: "core" };
drop = 1;
await signals.create(toGroup, "MSG3");
const pair = seen.slice(-2);
check("a dropped write is retried under the same key", pair.every((r) => r.key === "whatsapp:MSG3") && pair[0]!.body === pair[1]!.body);
drop = 2;
count = posts();
check("two drops are reported as unknown", (await refusal(() => signals.create(toGroup, "MSG4"))).includes("not known"));
check("and it stops there", posts() === count + 2);

status = 401;
count = posts();
const denied = await refusal(() => signals.create(toGroup, "MSG5"));
check("a refused token says so without printing it", denied.includes("access") && !denied.includes("test-token"));
check("a refusal is not retried", posts() === count + 1);
status = 200;
garbled = true;
check("a changed shape is an error, not an empty list", (await refusal(() => signals.open())).includes("Do not guess"));

server.closeAllConnections();
server.close();
console.log(failures ? `\n${failures} failed` : "\nall good");
process.exit(failures ? 1 : 0);
