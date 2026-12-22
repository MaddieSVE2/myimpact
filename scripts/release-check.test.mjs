// Run with: node --test scripts/release-check.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { changedFiles, parseArgs, parseGitHubRepo, pickRemote, summariseRuns } from "./release-check.mjs";

test("reads the owner and name from every form of GitHub remote", () => {
  const expected = { owner: "Acme", repo: "impact-app" };
  assert.deepEqual(parseGitHubRepo("https://github.com/Acme/impact-app.git"), expected);
  assert.deepEqual(parseGitHubRepo("https://github.com/Acme/impact-app"), expected);
  assert.deepEqual(parseGitHubRepo("https://github.com/Acme/impact-app/"), expected);
  assert.deepEqual(parseGitHubRepo("git@github.com:Acme/impact-app.git"), expected);
  assert.deepEqual(parseGitHubRepo("https://someone:a-token@github.com/Acme/impact-app.git\n"), expected);
  assert.equal(parseGitHubRepo("https://gitlab.com/Acme/impact-app.git"), null);
  assert.equal(parseGitHubRepo(""), null);
});

test("prefers the github remote, as Replit names it, then origin", () => {
  assert.equal(pickRemote(["origin", "github"], null), "github");
  assert.equal(pickRemote(["origin"], null), "origin");
  assert.equal(pickRemote(["upstream"], null), null);
  assert.equal(pickRemote(["origin", "upstream"], "upstream"), "upstream");
  assert.equal(pickRemote(["origin"], "github"), null);
});

test("reads its options and refuses one it does not know", () => {
  assert.deepEqual(parseArgs([]), { strict: false, remote: null, branch: "main" });
  assert.deepEqual(parseArgs(["--strict", "--remote", "origin", "--branch", "release"]), {
    strict: true,
    remote: "origin",
    branch: "release",
  });
  assert.throws(() => parseArgs(["--skip-everything"]), /Unknown option/);
});

test("sorts a commit's workflow runs into passed, failed and running", () => {
  const runs = [
    { id: 1, name: "Lint", status: "completed", conclusion: "success" },
    { id: 2, name: "API tests", status: "completed", conclusion: "failure" },
    { id: 3, name: "E2E", status: "in_progress", conclusion: null },
    { id: 4, name: "SW E2E", status: "completed", conclusion: "skipped" },
    { id: 5, name: "Web tests", status: "queued", conclusion: null },
    { id: 6, name: "Bundle Size", status: "completed", conclusion: "cancelled" },
  ];
  assert.deepEqual(summariseRuns(runs), {
    passed: ["Lint", "SW E2E"],
    failed: ["API tests", "Bundle Size"],
    running: ["E2E", "Web tests"],
  });
  assert.deepEqual(summariseRuns([]), { passed: [], failed: [], running: [] });
});

test("judges a workflow that was run again by its latest run", () => {
  const runs = [
    { id: 20, name: "E2E", status: "completed", conclusion: "success", run_attempt: 1 },
    { id: 10, name: "E2E", status: "completed", conclusion: "failure", run_attempt: 1 },
    { id: 30, name: "Lint", status: "completed", conclusion: "failure", run_attempt: 1 },
    { id: 30, name: "Lint", status: "completed", conclusion: "success", run_attempt: 2 },
  ];
  assert.deepEqual(summariseRuns(runs), { passed: ["E2E", "Lint"], failed: [], running: [] });
});

test("lists changed, renamed and untracked files", () => {
  const files = changedFiles("M\tsrc/a.ts\nR100\tsrc/old.ts\tsrc/new.ts\nD\tsrc/gone.ts\n", "notes.txt\n\n");
  assert.deepEqual(files, [
    { status: "M", path: "src/a.ts" },
    { status: "R", path: "src/new.ts" },
    { status: "D", path: "src/gone.ts" },
    { status: "?", path: "notes.txt" },
  ]);
  assert.deepEqual(changedFiles("", ""), []);
});
