// A small PostgREST fake for the sweep's Deno tests (not bundled: nothing
// the functions import pulls it in). Filters run in memory over the rows
// given per table; update() patches the rows the chain has narrowed to.
// Timestamps compare as strings, so tests use one ISO format throughout.
// failUpdates names tables whose update() returns an error and changes nothing;
// failReads, tables whose reads return an error. maxRows caps every read,
// as PostgREST's max-rows does (the first rows in table order).
// Filters on "properties.<col>" read the embedded properties object, as
// PostgREST's !inner embed filters do; order() sorts by one column.
// readErrors gives a table's reads a specific error (e.g. a Postgres code);
// unique names columns an insert must not repeat (it then fails with 23505
// and inserts nothing), as a unique index does.

export type Row = Record<string, unknown>;
export function fakeDb(tables: Record<string, Row[]>, opts: {
  failUpdates?: string[]; failReads?: string[]; maxRows?: number;
  readErrors?: Record<string, { code?: string; message: string }>;
  unique?: Record<string, string[]>;
} = {}) {
  let seq = 0;
  return {
    from(table: string) {
      const all = tables[table] ?? (tables[table] = []);
      let rows = [...all];
      let patch: Row | null = null;
      let insertError: { code: string; message: string } | null = null;
      let inserted = false;
      const b: Record<string, unknown> = {};
      // deno-lint-ignore no-explicit-any
      const self = b as Record<string, (...a: any[]) => unknown>;
      const col = (r: Row, c: string) => (c.startsWith("properties.") ? (r.properties as Row)?.[c.slice(11)] : r[c]);
      const finish = () => {
        if (insertError) return { data: null, error: insertError };
        if (!patch && !inserted && opts.readErrors?.[table]) return { data: null, error: opts.readErrors[table] };
        if (patch && opts.failUpdates?.includes(table)) return { data: null, error: { message: `fake update failed on ${table}` } };
        if (!patch && opts.failReads?.includes(table)) return { data: null, error: { message: `fake read failed on ${table}` } };
        if (patch) for (const r of rows) Object.assign(r, patch);
        return { data: !patch && opts.maxRows != null ? rows.slice(0, opts.maxRows) : rows, error: null };
      };
      // Any point in the chain can be awaited, as with supabase-js.
      self.then = (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) => Promise.resolve(finish()).then(res, rej);
      self.select = () => Object.assign(Object.create(b), { then: (res: (v: unknown) => unknown) => Promise.resolve(finish()).then(res) });
      self.insert = (row: unknown) => {
        const r: Row = { id: `v${++seq}`, ...(row as Row) };
        const clash = (opts.unique?.[table] ?? []).find(c => r[c] != null && all.some(x => x[c] === r[c]));
        if (clash) { insertError = { code: "23505", message: `duplicate key value violates unique constraint on ${table}.${clash}` }; rows = []; return b; }
        all.push(r); rows = [r]; inserted = true; return b;
      };
      self.update = (p: unknown) => { patch = p as Row; return b; };
      self.eq = (c: unknown, v: unknown) => { rows = rows.filter(r => col(r, c as string) === v); return b; };
      self.is = (c: unknown, _v: unknown) => { rows = rows.filter(r => col(r, c as string) == null); return b; };
      self.in = (c: unknown, v: unknown) => { rows = rows.filter(r => (v as unknown[]).includes(col(r, c as string))); return b; };
      const cmp = (c: unknown, f: (a: string) => boolean) => { rows = rows.filter(r => f(String(col(r, c as string)))); return b; };
      self.lt = (c: unknown, v: unknown) => cmp(c, a => a < String(v));
      self.lte = (c: unknown, v: unknown) => cmp(c, a => a <= String(v));
      self.gte = (c: unknown, v: unknown) => cmp(c, a => a >= String(v));
      self.gt = (c: unknown, v: unknown) => cmp(c, a => a > String(v));
      self.order = (c: unknown, o?: { ascending?: boolean }) => {
        const dir = o?.ascending === false ? -1 : 1;
        rows = [...rows].sort((x, y) => dir * String(col(x, c as string)).localeCompare(String(col(y, c as string))));
        return b;
      };
      self.neq = (c: unknown, v: unknown) => { rows = rows.filter(r => col(r, c as string) !== v); return b; };
      self.not = (c: unknown, op: unknown, v: unknown) => {
        if (op === "is" && v === null) { rows = rows.filter(r => col(r, c as string) != null); return b; }
        if (op !== "in") throw new Error(`fake not(${String(op)})`);
        const list = String(v).replace(/^\(|\)$/g, "").split(",");
        rows = rows.filter(r => !list.includes(String(r[c as string]))); return b;
      };
      // PostgREST or(): "col.op.val,col.op.val" with op eq or ilike (* is the wildcard).
      self.or = (expr: unknown) => {
        const terms = String(expr).split(",").map((t) => {
          const [c, op, ...rest] = t.split(".");
          const v = rest.join(".");
          if (op === "eq") return (r: Row) => String(r[c] ?? "") === v && r[c] != null;
          if (op === "ilike") {
            const re = new RegExp(`^${v.split("*").map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join(".*")}$`, "i");
            return (r: Row) => r[c] != null && re.test(String(r[c]));
          }
          throw new Error(`fake or(${op})`);
        });
        rows = rows.filter((r) => terms.some((f) => f(r))); return b;
      };
      self.limit = (n: unknown) => { rows = rows.slice(0, Number(n)); return Promise.resolve(finish()); };
      self.maybeSingle = () => { const o = finish(); return Promise.resolve({ data: o.data?.[0] ?? null, error: o.error }); };
      self.single = () => { const o = finish(); return Promise.resolve({ data: o.data?.[0] ?? null, error: o.error }); };
      return b;
    },
  // deno-lint-ignore no-explicit-any
  } as any;
}

