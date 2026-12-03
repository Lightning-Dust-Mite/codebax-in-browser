// Linux containment for the overlay Node smoke on a GitHub-hosted runner (CIB-75). The macOS path (sandbox-exec) is untouched; this module is
// used only when node-smoke.ts is started with `--containment hosted-linux-ci` and planHostedContainment accepts the environment.
// The boundary is the ephemeral runner VM. On top of it the bundle process gets, in this order of enforcement:
//   1. an empty network namespace (`unshare --net`): no interface is up, so every connect fails with ENETUNREACH;
//   2. an unprivileged uid and gid (nobody) with no groups, no capabilities and no_new_privs (`setpriv`): owner-only files and sockets of the
//      runner user (the home canary, the out dir, the unix socket) are unreachable;
//   3. `node --permission` (child only): no child process, no worker, fs read and write limited to the directories listed.
// Node 24's permission model does not restrict the network; the namespace does. sudo is used only to create the namespace and drop to nobody.
import fs from "node:fs";

export const NOBODY = 65534;
export const HOSTED_TIMEOUT_S = 100;
export const HOSTED_TOOLS = {
  sudo: "/usr/bin/sudo",
  unshare: "/usr/bin/unshare",
  setpriv: "/usr/bin/setpriv",
  env: "/usr/bin/env",
  timeout: "/usr/bin/timeout",
  prlimit: "/usr/bin/prlimit",
} as const;

export function haveHostedTools(exists: (p: string) => boolean = fs.existsSync): boolean {
  return Object.values(HOSTED_TOOLS).every((p) => exists(p));
}

/** The one place the hosted command line is built: [command, args] that run `inner` (an absolute program and its arguments) contained. */
export function hostedWrap(inner: readonly string[]): [string, string[]] {
  return [
    HOSTED_TOOLS.sudo,
    [
      "-n",
      HOSTED_TOOLS.unshare,
      "--net",
      HOSTED_TOOLS.setpriv,
      `--reuid=${NOBODY}`,
      `--regid=${NOBODY}`,
      "--clear-groups",
      "--no-new-privs",
      "--bounding-set=-all",
      "--inh-caps=-all",
      HOSTED_TOOLS.env,
      "-i",
      "PATH=/usr/bin:/bin",
      "LANG=C",
      // Resource bounds for the untrusted process: SIGKILL escalation after 5 s past the limit, and caps on processes (threads included),
      // open files and file size. There is no cgroup memory cap on the runner; the VM and the job timeout bound memory.
      HOSTED_TOOLS.timeout,
      "-k",
      "5",
      String(HOSTED_TIMEOUT_S),
      HOSTED_TOOLS.prlimit,
      "--nproc=512",
      "--nofile=256",
      "--fsize=67108864",
      ...inner,
    ],
  ];
}
