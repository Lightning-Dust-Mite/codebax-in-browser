Collector payload printed by `run_sw_lifetime.mjs` (45 s idle, no debugger, Chrome for Testing 143), transcribed from the console output of the original run (the runner did not yet write a file; it now accepts an out path):
{"first":{"lastStart":1796167390517,"starts":1},"second":{"lastStart":1796167435780,"starts":2},"delay":45000}
=> the service worker was started once at t0 and started again 45.3 s later (second.lastStart - first.lastStart = 45263 ms).
