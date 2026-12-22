#!/usr/bin/env node
// Pre-publish check. Run it in the Replit workspace before pressing Publish:
//
//   pnpm run release:check
//
// Publishing takes whatever is in the workspace, and nothing else checks
// that it is the code the tests ran on. This compares the two:
//
//   1. GitHub's main is fully merged into the workspace.
//   2. Every check that ran on that commit of main passed.
//   3. Which files here differ from that commit, so have not been tested.
//
// It ends READY TO PUBLISH, CHECKS PASSED, WITH UNTESTED FILES, or NOT READY
// TO PUBLISH, and exits non-zero only for the last. It reads only: it never
// commits, pushes, merges or changes a file.
//
// Options:
//   --strict        files that differ from GitHub's main make it NOT READY
//   --remote NAME   the git remote that points at GitHub (default: `github`
//                   when there is one, as in Replit, otherwise `origin`)
//   --branch NAME   the branch the tests run on (default: main)
//
// GitHub allows 60 unsigned requests an hour from one address. Set
// GITHUB_TOKEN (or GH_TOKEN) to a read-only token if that limit is reached.

import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";

const FAILED = new Set(["failure", "timed_out", "cancelled", "action_required", "startup_failure", "stale"]);
const MAX_FILES_SHOWN = 40;

/** The owner and name in a GitHub remote URL, in any of the forms git accepts. */
export function parseGitHubRepo(remoteUrl) {
  const m = /github\.com[:/]+([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?$/.exec(String(remoteUrl).trim());
  return m ? { owner: m[1], repo: m[2] } : null;
}

export function parseArgs(argv) {
  const args = { strict: false, remote: null, branch: "main" };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--strict") args.strict = true;
    else if (arg === "--remote" && argv[i + 1]) args.remote = argv[++i];
    else if (arg === "--branch" && argv[i + 1]) args.branch = argv[++i];
    else throw new Error(`Unknown option: ${arg}`);
  }
  return args;
}

/** `github` where there is one (Replit), otherwise `origin`. */
export function pickRemote(remotes, asked) {
  if (asked) return remotes.includes(asked) ? asked : null;
  return ["github", "origin"].find((name) => remotes.includes(name)) ?? null;
}

/**
 * Sorts the workflow runs for one commit. A workflow that was run again
 * counts once, by its latest run.
 */
export function summariseRuns(runs) {
  const latest = new Map();
  for (const run of runs) {
    const seen = latest.get(run.name);
    if (!seen || (run.run_attempt ?? 1) > (seen.run_attempt ?? 1) || run.id > seen.id) latest.set(run.name, run);
  }
  const passed = [];
  const failed = [];
  const running = [];
  for (const run of latest.values()) {
    if (run.status !== "completed") running.push(run.name);
    else if (FAILED.has(run.conclusion)) failed.push(run.name);
    else passed.push(run.name);
  }
  return { passed: passed.sort(), failed: failed.sort(), running: running.sort() };
}

/** Turns `git diff --name-status` and a list of untracked files into one list of changed paths. */
export function changedFiles(nameStatus, untracked) {
  const files = [];
  for (const line of nameStatus.split("\n")) {
    if (!line.trim()) continue;
    const [status, ...paths] = line.split("\t");
    files.push({ status: status[0], path: paths[paths.length - 1] });
  }
  for (const path of untracked.split("\n")) {
    if (path.trim()) files.push({ status: "?", path: path.trim() });
  }
  return files;
}

function git(args, { allowFailure = false } = {}) {
  try {
    return execFileSync("git", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  } catch (err) {
    if (allowFailure) return null;
    throw new Error(`git ${args[0]} failed: ${String(err.stderr || err.message).trim().split("\n")[0]}`, { cause: err });
  }
}

async function workflowRuns({ owner, repo }, sha) {
  const token = process.env.GITHUB_TOKEN || process.env.GH_TOKEN;
  const res = await fetch(
    `https://api.github.com/repos/${owner}/${repo}/actions/runs?head_sha=${sha}&event=push&per_page=100`,
    {
      headers: {
        Accept: "application/vnd.github+json",
        "User-Agent": "release-check",
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
    },
  );
  if (res.status === 403 || res.status === 429) {
    throw new Error("GitHub refused the request, most likely its hourly limit. Try again later, or set GITHUB_TOKEN.");
  }
  if (!res.ok) throw new Error(`GitHub answered ${res.status}.`);
  return (await res.json()).workflow_runs ?? [];
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const problems = [];
  const notes = [];

  const remotes = (git(["remote"]) || "").split("\n").filter(Boolean);
  const remote = pickRemote(remotes, args.remote);
  if (!remote) {
    throw new Error(args.remote ? `There is no git remote called ${args.remote}.` : "There is no git remote called github or origin.");
  }
  const repo = parseGitHubRepo(git(["remote", "get-url", remote]));
  if (!repo) throw new Error(`The ${remote} remote does not point at GitHub.`);
  const ref = `${remote}/${args.branch}`;

  console.log(`[1/3] Fetching ${args.branch} from GitHub (${repo.owner}/${repo.repo})`);
  git(["fetch", "--quiet", remote, `+refs/heads/${args.branch}:refs/remotes/${ref}`]);
  const tested = git(["rev-parse", ref]);
  console.log(`      GitHub ${args.branch}: ${tested.slice(0, 7)} ${git(["log", "-1", "--format=%s", ref])}`);
  console.log(`      This workspace: ${git(["rev-parse", "--short", "HEAD"])} ${git(["log", "-1", "--format=%s", "HEAD"])}`);

  const missing = Number(git(["rev-list", "--count", `HEAD..${ref}`]));
  if (missing > 0) {
    problems.push(
      `GitHub has ${missing} commit(s) this workspace does not. Bring them in first:\n` +
        `        git merge --no-edit ${ref}\n        bash scripts/post-merge.sh`,
    );
  } else {
    console.log(`      Everything on GitHub ${args.branch} is in this workspace`);
  }

  console.log(`[2/3] Checks that ran on ${tested.slice(0, 7)}`);
  try {
    const { passed, failed, running } = summariseRuns(await workflowRuns(repo, tested));
    for (const name of passed) console.log(`      passed   ${name}`);
    for (const name of running) console.log(`      running  ${name}`);
    for (const name of failed) console.log(`      FAILED   ${name}`);
    if (failed.length > 0) problems.push(`${failed.length} check(s) failed on GitHub ${args.branch}: ${failed.join(", ")}`);
    if (running.length > 0) problems.push(`${running.length} check(s) are still running: ${running.join(", ")}. Wait for them.`);
    if (passed.length + failed.length + running.length === 0) {
      problems.push(`No checks have run on ${tested.slice(0, 7)} yet. Wait a minute and run this again.`);
    }
  } catch (err) {
    problems.push(
      `Could not read the checks: ${err.message}\n` +
        `        You can look by hand at https://github.com/${repo.owner}/${repo.repo}/commits/${args.branch}`,
    );
  }

  console.log("[3/3] Files here that differ from what was tested");
  const files = changedFiles(
    git(["diff", "--name-status", ref]) ?? "",
    git(["ls-files", "--others", "--exclude-standard"]) ?? "",
  );
  if (files.length === 0) {
    console.log("      None: this workspace is exactly the code the checks ran on");
  } else {
    const ahead = Number(git(["rev-list", "--count", `${ref}..HEAD`]));
    const uncommitted = (git(["status", "--porcelain"]) || "").split("\n").filter(Boolean).length;
    console.log(`      ${files.length} file(s), from ${ahead} commit(s) only in this workspace and ${uncommitted} uncommitted change(s):`);
    for (const file of files.slice(0, MAX_FILES_SHOWN)) console.log(`        ${file.status}  ${file.path}`);
    if (files.length > MAX_FILES_SHOWN) console.log(`        ... and ${files.length - MAX_FILES_SHOWN} more`);
    const message = `${files.length} file(s) here differ from GitHub ${args.branch}, so the checks have not run on them.`;
    if (args.strict) problems.push(message);
    else notes.push(message);
  }

  if (problems.length > 0) {
    console.log("\nNOT READY TO PUBLISH:");
    for (const problem of problems) console.log(`  - ${problem}`);
    for (const note of notes) console.log(`  - Also: ${note}`);
    return false;
  }
  if (notes.length === 0) {
    console.log("\nREADY TO PUBLISH: this workspace is GitHub's main, and its checks passed.");
  } else {
    console.log("\nCHECKS PASSED, WITH UNTESTED FILES: GitHub's main is merged in and its checks passed, but");
    for (const note of notes) console.log(`${note} Publishing sends them live as they are.`);
  }
  return true;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().then(
    (ready) => process.exit(ready ? 0 : 1),
    (err) => {
      console.error(`\nNOT READY TO PUBLISH: the check itself could not run. ${err.message}`);
      process.exit(1);
    },
  );
}
