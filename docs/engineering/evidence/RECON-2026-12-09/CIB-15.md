# CIB-15 reconcile: Repository source access feasibility (Jira: To Do, no comments)

Read-only reconcile audit. Base `origin/mvp-1.1` at `5f8a2190`. Jira read live 2026-12-09 (description and all comments); nothing transitioned or commented. Docs only: no build, test or browser was run, so PASS here means a committed document, harness result or code path at this revision covers the criterion as written; measurements were executed by their original authors on the dates cited and were NOT re-run. No hosted-CI evidence is relied on. Labels: PASS, FAIL, NOT_RUN, NOT_VERIFIED, DEFERRED. Citations were opened and checked at this revision.

Acceptance (verbatim): "documented viable paths with measured bytes/requests; private support verdict (supported/limited/deferred) without bypassing ACLs. No third-party login automation." Objective: "how to fetch a commit snapshot in-browser: tarball/zipball vs contents/trees API vs raw, CORS from extension contexts, rate limits, private repo via explicit read-only fine-grained token or session."

Merged work: PR #1 (CIB-17 results log), PR #4 (CIB-16 extension probe harnesses); production fetch path in `apps/extension/src/fetcher.ts`; ADR-0021 (CIB-43) on mvp-1.1.

| # | Criterion | Status | Evidence | Gap |
|---|---|---|---|---|
| 1 | Viable paths documented: tarball/zipball, trees API, raw | PASS | `docs/discovery/RESULTS.md` L76-83 (table: codeload tar.gz 1,355,349 B; api tarball 302 to codeload; git/trees recursive 200, 11.5 KB; raw per file) | none |
| 2 | Measured bytes and requests | PASS (one repo) | RESULTS L76-83 (bytes per endpoint; rate counts 1 core call each; SW fetch 1.6 s) | Tarball size distribution for 10k/100k/1M LOC marked "to verify" (L83); later caps in `docs/engineering/SNAPSHOT-CAPS.md` are limits, not measurements |
| 3 | CORS from extension contexts | PASS | RESULTS L91-97 (SW and extension-page fetch of codeload OK with host_permissions; page-origin fetch fails); production `apps/extension/src/fetcher.ts:91` uses `credentials: "omit"` | none |
| 4 | Rate limits | PASS (documented) | RESULTS L83 (60 req/h core, 10 search unauthenticated); ADR-0021 section 3 table (60/h unauth, 5,000/h authenticated, WEB, 2026-12-09) | raw.githubusercontent throttling not measured (RESULTS L83) |
| 5 | Private support verdict (supported/limited/deferred) | NOT_VERIFIED as an accepted verdict | ADR-0021 is "status: PROPOSED" (L1) and recommends Option A, private unsupported (L117, L127); the shipped docs state "does not work with private repositories" (`apps/website/site-content/docs/security-and-privacy.md:71`) | No ACCEPTED verdict: ADR-0021 awaits independent security review (L3) and live private behaviour is NOT_RUN (L44, L150). Practical verdict = unsupported in 1.1, proposed not accepted |
| 6 | Without bypassing ACLs; no third-party login automation | PASS | Session reuse rejected in RESULTS L83; founder constraint D4 cited in ADR-0021 L23; fetcher omits credentials | none |

Transition recommendation: **KEEP_OPEN**. Exact missing item: an accepted private-repo support verdict (ADR-0021 moved from PROPOSED to ACCEPTED after its security review, or an owner-recorded verdict "deferred/unsupported" on the Jira ticket) and the tarball size distribution measurement (or an explicit DEFER). The public-path criteria 1-4 and 6 are evidenced.
