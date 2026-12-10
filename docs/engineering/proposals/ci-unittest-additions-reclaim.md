# Proposal: run `test_reclaim` and `test_tick` in CI (CIB-153)

`.github/workflows/**` is protected, so this is a proposal. In `.github/workflows/ci.yml`, step "Campaign continuation tests (Python)",
change

```
PYTHONDONTWRITEBYTECODE=1 PYTHONPATH=. python3 -m unittest -v test_campaign_resume
```

to

```
PYTHONDONTWRITEBYTECODE=1 PYTHONPATH=. python3 -m unittest -v test_campaign_resume test_reclaim
```

`test_reclaim` needs `git` only (it builds a throwaway repository in a temp dir and sets its own author identity). Locally the whole
`tools/campaign` discovery run passes (`python3 -m unittest discover -p 'test_*.py'`), which also covers `test_tick`.
