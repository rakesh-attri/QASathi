# Roadmap

A phase is complete only when its proof exists (screenshots or video)
and the feature parity score is updated. Estimates are focused-work
estimates, not promises. The full feature list lives in
[feature-matrix.csv](feature-matrix.csv): 61 features, 26 must-have.

| Phase | Deliverable | Proof required | Parity |
|---|---|---|---|
| P0 Spike, 1 week | App shell, OAuth sign-in, field identification | 5 Lead fields identified in a real org; replay after refresh; video | ~5% |
| P1 Studio, 2–3 weeks | Three-pane UI, tree, editor, checklist, connections | Create/save/reopen a test without defects | ~20% |
| P2 Step Builder, 2–3 weeks | Embedded capture, right-click, Add & Do | A captured test runs untouched | ~35% |
| P3 Runner, 2–3 weeks | Engine, live run, reports, API/SOQL steps | Create and Convert Lead demo green | ~50% |
| P4 Depth, 3–4 weeks | Full palette, data-driven tests, personas, debug, CLI | CLI run passes in CI | ~65% |
| P5 Test Management, 3–4 weeks | Plans, suites, cycles, defects, dashboards | Scheduled cycle produces a report | ~78% |
| P6 Launch, 2 weeks | Public releases, code signing, docs, website, community beta | An external user downloads, installs, and runs a first test | ~82% |
| P7 Cloud + AI, months | Parallel cloud runs, AI authoring, AI agent testing | 10 tests in parallel in the cloud | 90%+ |

First public release: P0–P4 plus P6, roughly 3–4 months.
Full-suite parity: 6+ months.

## Demo target

**Create and Convert Lead** — connect an org, capture the New Lead form
by right-clicking fields, convert the lead, verify the result with an
API step, then re-run the same test in a second environment. No code,
about ten minutes. Every phase is judged against progress toward this
demo and then beyond it.
