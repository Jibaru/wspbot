import { query } from "../lib/db.js";
import { wapi } from "../lib/wapi.js";
console.log("wapi session:", await wapi.status().catch((e) => `ERR ${e.status} ${e.message}`));
for (let i = 0; i < 4; i++) {
  const [now] = await query<{ now: string }>("select now()");
  const seen = await query("select id, created_at from seen_messages order by created_at desc limit 2");
  const st = await query("select id, label, (sound is not null) as has_sound, created_at from stickers order by id desc limit 1");
  const us = await query("select at, kind, characters from model_usage order by id desc limit 2");
  console.log(JSON.stringify({ now: now!.now, seen, st, us }));
  await new Promise((r) => setTimeout(r, 20000));
}
process.exit(0);
