// EOS ScoreCard · Company tab: "% of project launching", read from Asana
// (user, 2026-12-03: "en company también debemos agregarle … el % of project
// launching de Asana"; asked how it is counted: "Tareas hechas ÷ tareas";
// asked how it is filled: "Automático desde Asana").
//
// What it is. The team keeps a portfolio per quarter in Asana, "Q4 2026
// Launching Projects": one project per product being launched or updated,
// each with the same ~64 tasks. The number is, of every task of the projects
// in that portfolio, the share that is completed — what Asana itself calls a
// goal's progress by task completion (the company's earlier "Launching" goals
// were set that way).
//
// By week. A column holds the week before it, so it takes the portfolio as it
// stood when that week ended (Toronto midnight of the column's Sunday): the
// tasks created before that moment, and of those the ones completed before
// it. The week in progress takes it as it is now. The projects are the ones
// the portfolio holds today: Asana does not say when a project joined it.
//
// Which portfolio. The quarter of the week's last day (calendar quarters):
//   1. app_settings 'scorecard_launching' → { portfolios: { "2026-Q4": "<gid>" } };
//   2. else the portfolio named "Q<n> <year> Launching Projects" (found by
//      that name, capitals and spaces around it aside);
//   3. else no number for that week — never another quarter's.
//
// Asana is only read (GET). Secret ASANA_ACCESS_TOKEN: a personal access
// token of an account that sees those portfolios. Without it, or when Asana
// does not answer, nothing is written and the rest of the run goes on
// (`diag.asana` says why).
//
// It writes the Company tab's own table through scorecard-fill, like the
// credit memos: keys launch_pct (a fraction), launch_done, launch_tasks.

type Out = { key: string; week: string; value: number };
type Tools = { addDays: (day: string, n: number) => string; etMs: (day: string) => number };
type Task = { created: number; done: number | null };

const API = "https://app.asana.com/api/1.0";
export const LAUNCH_SETTING = "scorecard_launching";
export const LAUNCH_KEYS = { pct: "launch_pct", done: "launch_done", tasks: "launch_tasks" };

/** "2026-Q4" of a day ('YYYY-MM-DD'), and the name the team gives that quarter's portfolio. */
export function launchQuarter(day: string): { key: string; name: string } {
  const year = day.slice(0, 4);
  const q = Math.floor((Number(day.slice(5, 7)) - 1) / 3) + 1;
  return { key: `${year}-Q${q}`, name: `Q${q} ${year} Launching Projects` };
}
const sameName = (a: string, b: string) => a.trim().replace(/\s+/g, " ").toLowerCase() === b.trim().replace(/\s+/g, " ").toLowerCase();

/** One GET of Asana's API (every page of it). Never anything but a GET. */
async function readAll(path: string, token: string, counter: { calls: number }): Promise<any[]> {
  const out: any[] = [];
  let offset: string | null = null;
  for (let page = 0; page < 50; page += 1) {
    const url = `${API}${path}${offset ? `${path.includes("?") ? "&" : "?"}offset=${encodeURIComponent(offset)}` : ""}`;
    let res: Response | null = null;
    for (let attempt = 0; attempt < 4; attempt += 1) {
      counter.calls += 1;
      res = await fetch(url, { method: "GET", headers: { Authorization: `Bearer ${token}`, Accept: "application/json" } });
      if (res.status !== 429) break;
      // Asana asks to wait: at most 10 s, three times
      const wait = Math.min(10, Math.max(1, Number(res.headers.get("retry-after")) || 2));
      await res.text().catch(() => "");
      await new Promise((r) => setTimeout(r, wait * 1000));
    }
    if (!res || !res.ok) {
      let said = "";
      try { said = ((await res!.json())?.errors ?? []).map((e: any) => e?.message).filter(Boolean).join("; "); } catch { /* not json */ }
      throw new Error(`Asana answered ${res?.status ?? "nothing"} for ${path.split("?")[0]}${said ? `: ${said.slice(0, 200)}` : ""}`);
    }
    const body = await res.json();
    const data = body?.data;
    if (Array.isArray(data)) out.push(...data); else if (data) out.push(data);
    offset = body?.next_page?.offset ?? null;
    if (!offset) break;
  }
  return out;
}

/** Runs `job` over `items`, `size` at a time. */
async function inBatches<T, R>(items: T[], size: number, job: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = [];
  for (let i = 0; i < items.length; i += size) out.push(...await Promise.all(items.slice(i, i + size).map(job)));
  return out;
}

/**
 * The Company tab's "% of project launching" for the run's columns.
 *
 * @param admin   the service client (reads app_settings)
 * @param loop    the columns of the run (Sundays)
 * @param today   today in Eastern time
 * @param diag    the run's diagnostics: `diag.asana` says what was read, or why nothing was
 */
export async function companyLaunching({ admin, loop, today, tools: t, diag }: { admin: any; loop: string[]; today: string; tools: Tools; diag: Record<string, any> }): Promise<Out[]> {
  const token = Deno.env.get("ASANA_ACCESS_TOKEN");
  if (!token) { diag.asana = { skipped: "no ASANA_ACCESS_TOKEN" }; return []; }
  const counter = { calls: 0 };
  const note: Record<string, any> = { quarters: {} };
  diag.asana = note;
  try {
    // Each column: the moment it is judged at, and the quarter of its last day so far.
    const now = Date.now();
    const columns = loop
      .filter((c) => t.addDays(c, -7) <= today)
      .map((c) => {
        const last = t.addDays(c, -1) <= today ? t.addDays(c, -1) : today;
        return { column: c, at: Math.min(t.etMs(c), now), quarter: launchQuarter(last) };
      });
    if (!columns.length) return [];

    const { data: setRow } = await admin.from("app_settings").select("value").eq("key", LAUNCH_SETTING).maybeSingle();
    const setting = setRow?.value ?? {};
    const named: Record<string, string> = setting.portfolios ?? {};

    // The portfolio of each quarter the run needs.
    let workspace: string | null = setting.workspace ? String(setting.workspace) : null;
    const portfolioOf = new Map<string, { gid: string; name: string | null } | null>();
    const wanted = new Map<string, string>();
    for (const { quarter } of columns) {
      if (portfolioOf.has(quarter.key)) continue;
      wanted.set(quarter.key, quarter.name);
      if (named[quarter.key]) { portfolioOf.set(quarter.key, { gid: String(named[quarter.key]), name: null }); continue; }
      if (!workspace) {
        const me = await readAll("/users/me?opt_fields=workspaces.gid", token, counter);
        workspace = me[0]?.workspaces?.[0]?.gid ?? null;
        if (!workspace) throw new Error("Asana gave no workspace for this token");
      }
      const found = await readAll(`/workspaces/${workspace}/typeahead?resource_type=portfolio&count=50&opt_fields=name&query=${encodeURIComponent(quarter.name)}`, token, counter);
      const hit = found.find((p) => sameName(String(p?.name ?? ""), quarter.name));
      portfolioOf.set(quarter.key, hit ? { gid: String(hit.gid), name: String(hit.name).trim() } : null);
    }

    // Every task of each portfolio's projects: when it was created, when it was completed.
    const tasksOf = new Map<string, Task[]>();
    for (const [key, portfolio] of portfolioOf) {
      if (!portfolio) { note.quarters[key] = { missing: `no portfolio named "${wanted.get(key)}" in Asana and none set for ${key}` }; continue; }
      const items = await readAll(`/portfolios/${portfolio.gid}/items?opt_fields=name,resource_type&limit=100`, token, counter);
      const projects = items.filter((i) => i?.resource_type === "project");
      const lists = await inBatches(projects, 5, (p) => readAll(`/projects/${p.gid}/tasks?opt_fields=completed,completed_at,created_at&limit=100`, token, counter));
      const tasks: Task[] = lists.flat().map((x) => ({
        created: Date.parse(x?.created_at ?? "") || 0,
        done: x?.completed ? (Date.parse(x?.completed_at ?? "") || 0) : null,
      }));
      tasksOf.set(key, tasks);
      note.quarters[key] = { portfolio: portfolio.gid, ...(portfolio.name ? { name: portfolio.name } : {}), projects: projects.length, tasks: tasks.length, done: tasks.filter((x) => x.done != null).length };
    }

    const out: Out[] = [];
    for (const c of columns) {
      const tasks = tasksOf.get(c.quarter.key);
      if (!tasks) continue;
      const there = tasks.filter((x) => x.created < c.at);
      if (!there.length) continue;
      const done = there.filter((x) => x.done != null && x.done < c.at).length;
      out.push(
        { key: LAUNCH_KEYS.pct, week: c.column, value: Math.round((done / there.length) * 10000) / 10000 },
        { key: LAUNCH_KEYS.done, week: c.column, value: done },
        { key: LAUNCH_KEYS.tasks, week: c.column, value: there.length },
      );
    }
    note.calls = counter.calls;
    return out;
  } catch (err) {
    // Asana not answering never stops the run: the numbers stay as they were.
    note.error = String((err as Error)?.message ?? err).slice(0, 300);
    note.calls = counter.calls;
    return [];
  }
}
