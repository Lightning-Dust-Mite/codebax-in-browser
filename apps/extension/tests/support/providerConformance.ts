// Language-neutral provider conformance rules (CIB-120, ADR-0018 section 7). A `Subject` is anything that can be handed an analyze
// request for a language id and answers on the analyzer wire (result, cancel-ack or error), plus spies saying which providers were
// invoked. The rules below hold for ANY provider set; they name no language. Each rule throws on a violation so the same rule can
// pass a real subject and be shown to FAIL a deliberately broken one (negative controls, providerConformance.test.ts).
// Test-only: it lives outside src/ and is not shipped.

export type WireMsg = { type: string; id: string; [k: string]: unknown };

export type Subject = {
  /** Every language id this subject claims to support, with the provider that serves it (languages may share a provider). */
  registered: readonly { language: string; provider: string }[];
  /** Hand one analyze request for `language` (with a valid fixture snapshot of that language) to the subject. */
  send(id: string, language: string): void;
  cancel(id: string): void;
  /** Let every queued job and microtask run. */
  flush(): Promise<void>;
  /** Terminal wire messages (`result`, `cancel-ack`, `error`) sent for `id`, in order. */
  terminals(id: string): WireMsg[];
  /** Providers constructed or invoked so far (a spy, not a registry listing). */
  loaded(): string[];
  /** Number of times a provider's heavyweight shared assets (e.g. compiler libs) were requested so far. */
  assetsRequested(): number;
  /** Make the next provider call for `language` throw (`throw`) or reject (`reject`). */
  failNext(language: string, mode: "throw" | "reject"): void;
};

export type Rule = { name: string; check: (make: () => Subject) => Promise<void> };

/** Ids no registry may serve. Includes case and whitespace variants of real ids and words that exist on Object.prototype. */
export const UNKNOWN_LANGUAGES: readonly string[] = [
  "ruby",
  "go",
  "Python",
  "TYPESCRIPT",
  "typescript ",
  " python",
  "type script",
  "constructor",
  "__proto__",
  "toString",
  "hasOwnProperty",
];

function assert(cond: boolean, message: string): asserts cond {
  if (!cond) throw new Error(message);
}

async function run(s: Subject, id: string, language: string): Promise<WireMsg[]> {
  s.send(id, language);
  await s.flush();
  return s.terminals(id);
}

const one = (msgs: WireMsg[], what: string): WireMsg => {
  assert(msgs.length === 1, `${what}: expected exactly one terminal message, got ${msgs.length}`);
  return msgs[0] as WireMsg;
};

const isUnsupported = (m: WireMsg): boolean => {
  const v = m["verdict"] as { status?: string; reason?: string } | undefined;
  return m.type === "result" && v?.status === "unavailable" && v.reason === "unsupported-language";
};

/** The message without its job id, so two runs of the same input compare equal. */
const stable = (m: WireMsg): string =>
  JSON.stringify(m, (k, v) =>
    k === "id" ? undefined : v instanceof Uint8Array ? [...v] : v instanceof Map ? [...v] : v,
  );

/** Overwrite every byte payload in a wire message, as a careless consumer mutating the answer in place would. */
function scribble(m: WireMsg): void {
  const walk = (v: unknown): void => {
    if (v instanceof Uint8Array) v.fill(0xff);
    else if (Array.isArray(v)) for (const x of v) walk(x);
    else if (v !== null && typeof v === "object") for (const x of Object.values(v)) walk(x);
  };
  walk(m);
}

export const RULES: readonly Rule[] = [
  {
    name: "zero-initialization: constructing a subject loads no provider and requests no assets",
    async check(make) {
      const s = make();
      assert(s.registered.length > 0, "a subject must register at least one language");
      assert(s.loaded().length === 0, `providers loaded before any selection: ${s.loaded().join(",")}`);
      assert(s.assetsRequested() === 0, "assets requested before any selection");
    },
  },
  {
    name: "lookup: each registered language reaches its provider, and only that provider is loaded",
    async check(make) {
      for (const { language, provider } of make().registered) {
        const s = make();
        const m = one(await run(s, "req-00000001", language), `registered language ${language}`);
        assert(m.type === "result" && !isUnsupported(m), `registered language ${language} was answered ${stable(m)}`);
        assert(
          s.loaded().length > 0 && s.loaded().every((p) => p === provider),
          `language ${language} loaded [${s.loaded().join(",")}], wanted only [${provider}]`,
        );
      }
    },
  },
  {
    name: "unsupported: an unknown language id is an explicit unsupported-language result, never a silent fallback",
    async check(make) {
      for (const language of UNKNOWN_LANGUAGES) {
        const s = make();
        const m = one(await run(s, "req-00000001", language), `unknown language ${JSON.stringify(language)}`);
        assert(isUnsupported(m), `unknown language ${JSON.stringify(language)} was answered ${stable(m)}`);
        assert(
          (m["verdict"] as object | undefined) !== undefined &&
            JSON.stringify(Object.keys(m["verdict"] as object).sort()) === '["reason","status"]',
          `unsupported verdict for ${JSON.stringify(language)} carries extra fields`,
        );
      }
    },
  },
  {
    name: "zero-initialization: an unknown language loads no provider and requests no assets",
    async check(make) {
      for (const language of UNKNOWN_LANGUAGES) {
        const s = make();
        await run(s, "req-00000001", language);
        assert(
          s.loaded().length === 0,
          `unknown language ${JSON.stringify(language)} loaded [${s.loaded().join(",")}]`,
        );
        assert(s.assetsRequested() === 0, `unknown language ${JSON.stringify(language)} requested provider assets`);
      }
    },
  },
  {
    name: "lazy: selecting one language never loads another language's provider",
    async check(make) {
      const reg = make().registered;
      for (const a of reg) {
        const s = make();
        await run(s, "req-00000001", a.language);
        const others = new Set(reg.filter((r) => r.provider !== a.provider).map((r) => r.provider));
        for (const p of s.loaded()) assert(!others.has(p), `${a.language} also loaded provider ${p}`);
      }
    },
  },
  {
    name: "isolation: another language's work never changes a provider's answer",
    async check(make) {
      for (const a of make().registered) {
        const alone = stable(one(await run(make(), "req-00000001", a.language), `${a.language} alone`));
        const s = make();
        let n = 5;
        for (const b of s.registered) if (b.language !== a.language) await run(s, `req-0000000${n++}`, b.language);
        const after = stable(one(await run(s, "req-00000001", a.language), `${a.language} after others`));
        assert(after === alone, `${a.language} answered differently after other languages ran`);
      }
    },
  },
  {
    name: "isolation: separate subjects share no mutable state, and mutating an answer cannot change a later one",
    async check(make) {
      for (const a of make().registered) {
        const first = make();
        const m1 = one(await run(first, "req-00000001", a.language), `${a.language} first`);
        const expected = stable(m1);
        scribble(m1);
        const second = make();
        assert(second.loaded().length === 0, "a new subject started with providers already loaded");
        const m2 = one(await run(second, "req-00000001", a.language), `${a.language} second`);
        assert(stable(m2) === expected, `${a.language} answer depended on state left by an earlier subject`);
        const again = one(await run(first, "req-00000002", a.language), `${a.language} rerun`);
        assert(stable(again) === expected, `${a.language} rerun differs after the earlier answer was mutated`);
      }
    },
  },
  {
    name: "cancel: a job cancelled before it starts ends in exactly one cancel-ack and never reaches a provider",
    async check(make) {
      for (const { language } of make().registered) {
        const s = make();
        s.send("req-00000001", language);
        s.cancel("req-00000001");
        await s.flush();
        const m = one(s.terminals("req-00000001"), `cancelled ${language}`);
        assert(m.type === "cancel-ack", `cancelled ${language} job ended in ${m.type}`);
        assert(s.loaded().length === 0, `cancelled ${language} job still loaded [${s.loaded().join(",")}]`);
      }
    },
  },
  {
    name: "cancel: cancelling an unknown or finished job produces no second terminal message",
    async check(make) {
      const lang = (make().registered[0] as { language: string }).language;
      const s = make();
      s.cancel("req-99999999");
      await s.flush();
      assert(s.terminals("req-99999999").length === 0, "a cancel for an unknown job produced a terminal message");
      await run(s, "req-00000001", lang);
      s.cancel("req-00000001");
      await s.flush();
      assert(s.terminals("req-00000001").length === 1, "a late cancel added a second terminal message");
    },
  },
  {
    name: "error shape: a provider that throws or rejects ends in one fixed, detail-free internal error",
    async check(make) {
      for (const { language } of make().registered) {
        for (const mode of ["throw", "reject"] as const) {
          const s = make();
          s.failNext(language, mode);
          const m = one(await run(s, "req-00000001", language), `${mode} in ${language}`);
          assert(
            m.type === "error" && m["code"] === "internal" && Object.keys(m).sort().join() === "channel,code,id,type,v",
            `${mode} in ${language} produced ${stable(m)}`,
          );
        }
      }
    },
  },
  {
    name: "error shape: the unsupported and success shapes are the same on every run",
    async check(make) {
      const s = make();
      const lang = (s.registered[0] as { language: string }).language;
      const a = stable(one(await run(s, "req-00000001", "ruby"), "unsupported 1"));
      const b = stable(one(await run(s, "req-00000002", "ruby"), "unsupported 2"));
      assert(a === b, "unsupported answer is not stable");
      const c = one(await run(s, "req-00000003", lang), "success 1");
      const d = one(await run(s, "req-00000004", lang), "success 2");
      assert(stable(c) === stable(d), `${lang} answer is not stable across runs`);
    },
  },
];
