// US-071 / FR-146, AC-13.5: a shell is only ever built from a web app whose suite passes. The shell
// shows the production web bundle, so a red web build must not produce a shell.
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

/** Runs the web suite and build; returns whether the shell may be built. `run` is replaceable for tests. */
export function gate(run = defaultRun, log = console) {
  for (const task of ['test', 'build']) {
    const ok = run('pnpm', ['exec', 'turbo', 'run', task, '--filter=@ufe/web']);
    if (!ok) {
      log.error(`The web ${task} failed: the desktop shell build is refused (FR-146).`);
      return false;
    }
  }
  return true;
}

function defaultRun(command, args) {
  return spawnSync(command, args, { stdio: 'inherit', cwd: fileURLToPath(new URL('../../..', import.meta.url)) }).status === 0;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  // Inside a full turbo run the web test and build are this task's dependencies already (turbo.json),
  // so here they come straight from turbo's cache; run alone, they run for real.
  process.exit(gate() ? 0 : 1);
}
