import "server-only";
import { config } from "./config";
import { query } from "./db";
import * as supporters from "./supporters";

/**
 * How often one person may set the bot working.
 *
 * Checked before anything expensive happens — before the model, before web search, before any
 * media work — because the whole point is to not spend money on the eleventh message in a
 * minute. It runs on two small indexed queries.
 *
 * A sliding window rather than fixed buckets: with buckets, someone can send their whole
 * allowance at 11:59:59 and again at 12:00:00 and never be stopped.
 *
 * Quotas live in `rate_limits`, edited by hand. There is deliberately no tool for changing them
 * — a bot that raises your limit because you asked nicely is not a rate limiter.
 */

export type Decision =
  | { allowed: true }
  | {
      allowed: false;
      /** Seconds until a slot frees. Always at least 1, so the message never says "wait 0". */
      waitSeconds: number;
      quota: number;
      /** False when this person was already told within the window; stops reply-per-spam. */
      shouldReply: boolean;
    };

const WINDOW = "1 minute";

/**
 * A person's allowance: their own row, then the supporter perk, then the deployment default.
 *
 * The perk is **computed rather than stored**. A row written when somebody became a supporter
 * would quietly outlive them being removed from the list, and nobody would notice for a year.
 * This is also the single place the allowance is decided, and it already runs before anything
 * costs money — so the perk cannot drift out of sync with who is on the list.
 *
 * An explicit row still wins, which is what makes it an override rather than a suggestion.
 */
const quotaFor = async (userId: string): Promise<number> => {
  const rows = await query<{ per_minute: number }>(
    "select per_minute from rate_limits where user_id = $1",
    [userId],
  );
  const configured = rows[0]?.per_minute;
  if (typeof configured === "number" && configured > 0) return configured;

  if ((await supporters.handles()).has(supporters.normalise(userId))) {
    return Math.max(config.supporterRateLimit(), config.defaultRateLimit());
  }
  return config.defaultRateLimit();
};

/**
 * Decide, and record the call when it is allowed.
 *
 * A refused call is deliberately *not* recorded, or someone hammering the bot would keep their
 * own window permanently full and never recover.
 */
export const check = async (userId: string, chat: string): Promise<Decision> => {
  const quota = await quotaFor(userId);

  const [{ used } = { used: "0" }] = await query<{ used: string }>(
    `select count(*)::text as used
       from bot_calls
      where user_id = $1 and kind = 'call' and at > now() - $2::interval`,
    [userId, WINDOW],
  );

  if (Number(used) < quota) {
    await query("insert into bot_calls (user_id, chat, kind) values ($1, $2, 'call')", [
      userId,
      chat,
    ]);
    return { allowed: true };
  }

  /**
   * When the quota-th most recent call leaves the window, a slot frees. Taking the minimum of
   * the most recent `quota` calls is what makes that exact rather than a guess of a full window.
   */
  const [wait] = await query<{ wait_seconds: number }>(
    `select greatest(1, ceil(extract(epoch from (min(at) + $2::interval - now()))))::int as wait_seconds
       from (
         select at from bot_calls
          where user_id = $1 and kind = 'call' and at > now() - $2::interval
          order by at desc
          limit $3
       ) recent`,
    [userId, WINDOW, quota],
  );

  // Tell them once per window. Otherwise ten messages get ten refusals, which is worse spam
  // than the thing being limited.
  const [warned] = await query<{ count: string }>(
    `select count(*)::text as count
       from bot_calls
      where user_id = $1 and kind = 'warned' and at > now() - $2::interval`,
    [userId, WINDOW],
  );
  const shouldReply = Number(warned?.count ?? "0") === 0;
  if (shouldReply) {
    await query("insert into bot_calls (user_id, chat, kind) values ($1, $2, 'warned')", [
      userId,
      chat,
    ]);
  }

  return {
    allowed: false,
    waitSeconds: wait?.wait_seconds ?? 60,
    quota,
    shouldReply,
  };
};

/**
 * A second, slower allowance for one particular kind of work inside a turn.
 *
 * The per-minute check above decides whether a turn happens at all. This is for something a
 * turn can do that costs more than the turn itself — a YouTube download draws on a daily quota
 * shared by every group — so one person asking politely once a minute cannot spend it alone.
 *
 * Recorded only when allowed, like `check`, and for the same reason. The window cannot be longer
 * than an hour: `prune` forgets rows older than that.
 */
export const spend = async (
  userId: string,
  chat: string,
  kind: string,
  limit: number,
  window = "1 hour",
): Promise<{ allowed: true } | { allowed: false; waitMinutes: number }> => {
  const [{ used, wait } = { used: "0", wait: 0 }] = await query<{ used: string; wait: number }>(
    `select count(*)::text as used,
            coalesce(greatest(1, ceil(extract(epoch from (min(at) + $3::interval - now())) / 60)), 1)::int as wait
       from bot_calls
      where user_id = $1 and kind = $2 and at > now() - $3::interval`,
    [userId, kind, window],
  );
  if (Number(used) >= limit) return { allowed: false, waitMinutes: wait };

  await query("insert into bot_calls (user_id, chat, kind) values ($1, $2, $3)", [
    userId,
    chat,
    kind,
  ]);
  return { allowed: true };
};

/** The wording someone actually sees. Fixed text: no model call happens on a refusal. */
export const refusalMessage = (decision: Extract<Decision, { allowed: false }>): string =>
  `You exceeded the limit of ${decision.quota} message${decision.quota === 1 ? "" : "s"} per minute. ` +
  `Wait ${decision.waitSeconds} second${decision.waitSeconds === 1 ? "" : "s"}.`;

export type Quota = {
  userId: string;
  perMinute: number;
  note: string | null;
  updatedAt: Date;
};

/**
 * The quotas someone has actually set. Anyone absent gets the deployment default, so this is a
 * list of exceptions rather than of people.
 */
export const listQuotas = async (): Promise<Quota[]> => {
  const rows = await query<{
    user_id: string;
    per_minute: number;
    note: string | null;
    updated_at: Date;
  }>("select user_id, per_minute, note, updated_at from rate_limits order by updated_at desc");
  return rows.map((r) => ({
    userId: r.user_id,
    perMinute: r.per_minute,
    note: r.note,
    updatedAt: r.updated_at,
  }));
};

export const setQuota = async (
  userId: string,
  perMinute: number,
  note: string | null,
): Promise<void> => {
  await query(
    `insert into rate_limits (user_id, per_minute, note) values ($1, $2, $3)
     on conflict (user_id) do update
       set per_minute = excluded.per_minute, note = excluded.note, updated_at = now()`,
    [userId, perMinute, note],
  );
};

/** Removing the row returns that person to the default rather than giving them no limit. */
export const clearQuota = (userId: string): Promise<unknown[]> =>
  query("delete from rate_limits where user_id = $1", [userId]);

/**
 * Old rows serve no purpose once they leave the window; an hour is plenty of slack for any
 * clock skew. Called from the session watchdog, which already ticks on a timer.
 */
export const prune = async (): Promise<void> => {
  await query("delete from bot_calls where at < now() - interval '1 hour'").catch((err) =>
    console.warn("[rate-limit] prune failed:", err instanceof Error ? err.message : err),
  );
};
