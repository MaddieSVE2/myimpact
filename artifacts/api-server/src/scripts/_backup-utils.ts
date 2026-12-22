/**
 * Shared helpers for the database backup scripts (backup-db.ts and
 * backup-prod-db.ts). Centralised so both scripts use the same
 * App Storage client configuration, path parsing, and human-readable
 * formatting — there is one source of truth for how a backup is
 * uploaded and reported.
 */
import { spawn } from "child_process";
import { createInterface } from "readline";
import { Transform, type Readable } from "stream";
import { pipeline } from "stream/promises";
import { createGunzip } from "zlib";
import { Storage } from "@google-cloud/storage";

const REPLIT_SIDECAR_ENDPOINT = "http://127.0.0.1:1106";

export const storage = new Storage({
  credentials: {
    audience: "replit",
    subject_token_type: "access_token",
    token_url: `${REPLIT_SIDECAR_ENDPOINT}/token`,
    type: "external_account",
    credential_source: {
      url: `${REPLIT_SIDECAR_ENDPOINT}/credential`,
      format: { type: "json", subject_token_field_name: "access_token" },
    },
    universe_domain: "googleapis.com",
  },
  projectId: "",
});

export function parseObjectStorageDir(privateDir: string): {
  bucket: string;
  prefix: string;
} {
  const trimmed = privateDir.replace(/^\/+/, "").replace(/\/+$/, "");
  if (!trimmed) {
    throw new Error("PRIVATE_OBJECT_DIR is empty after trimming.");
  }
  const slash = trimmed.indexOf("/");
  if (slash === -1) {
    throw new Error(
      `PRIVATE_OBJECT_DIR "${privateDir}" must be of the form "/<bucket>/<prefix>" ` +
        `(e.g. "/replit-objstore-xxx/.private"). Got no "/" inside the value.`,
    );
  }
  const bucket = trimmed.slice(0, slash);
  const prefix = trimmed.slice(slash + 1);
  if (!bucket || !prefix) {
    throw new Error(
      `PRIVATE_OBJECT_DIR "${privateDir}" must include both a bucket and a prefix.`,
    );
  }
  return { bucket, prefix };
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function utcTimestamp(): string {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  return (
    `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}` +
    `T${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}`
  );
}

/** `databaseUrl` pointed at another database on the same server. */
export function scratchDatabaseUrl(databaseUrl: string, databaseName: string): string {
  const url = new URL(databaseUrl);
  url.pathname = `/${databaseName}`;
  return url.toString();
}

/**
 * True when two connection strings name the same database on the same
 * server. Neon's pooled host (`<endpoint>-pooler.<region>…`) and its direct
 * host are the same server.
 */
export function sameDatabase(a: string, b: string): boolean {
  const key = (raw: string) => {
    const url = new URL(raw);
    const [first = "", ...rest] = url.hostname.toLowerCase().split(".");
    const host = [first.replace(/-pooler$/, ""), ...rest].join(".");
    return `${host}:${url.port || "5432"}${decodeURIComponent(url.pathname)}`;
  };
  return key(a) === key(b);
}

/** The PostgreSQL versions named at the top of a plain-SQL dump, or null where it names none. */
export function dumpVersions(header: string): { server: string | null; pgDump: string | null } {
  return {
    server: /^-- Dumped from database version (\S+)/m.exec(header)?.[1] ?? null,
    pgDump: /^-- Dumped by pg_dump version (\S+)/m.exec(header)?.[1] ?? null,
  };
}

/** The message of an error line that psql wrote while running a script, or null for any other line. */
export function psqlErrorMessage(line: string): string | null {
  const m = /^(?:psql:\S*:\d+: )?(?:ERROR|FATAL|PANIC):\s+(.*)$/.exec(line);
  return m ? m[1]!.trim() : null;
}

/**
 * Errors that only mean the server being restored into is older than the one
 * the dump came from. `pg_attver` is an internal per-column option that
 * newer PostgreSQL releases write into dumps as
 * `ALTER TABLE … ALTER COLUMN … SET (pg_attver=…)`; an older server refuses
 * that statement and carries on. Tables and rows do not depend on it.
 */
const OLDER_SERVER_ONLY = [/^unrecognized parameter "pg_attver"$/];

export function isOlderServerOnlyError(message: string): boolean {
  return OLDER_SERVER_ONLY.some((pattern) => pattern.test(message));
}

export const PSQL_NOT_INSTALLED = "psql is not installed here. Run this from the Replit workspace Shell.";
/** How much of the start of the dump is kept to read its version header. */
const HEADER_CHARS = 4096;

export interface RestoreOutcome {
  /** Statements refused only because this server is older than the one the backup came from. */
  olderServerOnly: number;
  /** Every other error. Any of these fails the test. */
  unexpected: number;
  firstUnexpected: string | null;
  /** The PostgreSQL the backup came from, read from the dump's header. */
  dumpedFrom: string | null;
}

/**
 * Feeds the gzipped dump to psql and reads every error it reports. psql is
 * not told to stop at the first error, so one statement an older server
 * refuses does not hide whether the rest of the backup restores.
 * `psqlCommand` is for tests, which stand in a script for psql.
 */
export async function restoreDump(
  url: string,
  gzipped: Readable,
  psqlCommand: readonly string[] = ["psql"],
): Promise<RestoreOutcome> {
  const [file = "psql", ...leading] = psqlCommand;
  const proc = spawn(file, [...leading, "-X", "-q", "-d", url], { stdio: ["pipe", "ignore", "pipe"] });
  const outcome: RestoreOutcome = { olderServerOnly: 0, unexpected: 0, firstUnexpected: null, dumpedFrom: null };

  // Counted as they arrive: after a failed table load psql reports an error
  // for every row, so the errors are never all kept, and only the first
  // unexpected one (the cause) is shown.
  let clientError = "";
  const lines = createInterface({ input: proc.stderr! });
  lines.on("line", (line) => {
    const message = psqlErrorMessage(line);
    if (message === null) {
      if (line.startsWith("psql:") && clientError.length < 500) clientError += `${line}\n`;
    } else if (isOlderServerOnlyError(message)) {
      outcome.olderServerOnly++;
    } else {
      outcome.unexpected++;
      outcome.firstUnexpected ??= message.slice(0, 300);
    }
  });
  const errorsRead = new Promise<void>((resolve) => lines.once("close", resolve));

  let header = "";
  const readHeader = new Transform({
    transform(chunk: Buffer, _encoding, done) {
      if (header.length < HEADER_CHARS) header += chunk.toString("utf8", 0, HEADER_CHARS - header.length);
      done(null, chunk);
    },
  });

  const exited = new Promise<void>((resolve, reject) => {
    proc.on("error", (err: NodeJS.ErrnoException) => reject(err.code === "ENOENT" ? new Error(PSQL_NOT_INSTALLED) : err));
    proc.on("close", (code) =>
      code === 0
        ? resolve()
        : reject(new Error(`psql exited with ${code}: ${outcome.firstUnexpected ?? (clientError.trim() || "no error text")}`)),
    );
  });
  // psql closing early breaks the pipe: its own error is the one worth reporting.
  const [fed, done] = await Promise.allSettled([pipeline(gzipped, createGunzip(), readHeader, proc.stdin!), exited]);
  await errorsRead;
  if (done.status === "rejected") throw done.reason;
  if (fed.status === "rejected") throw fed.reason;
  outcome.dumpedFrom = dumpVersions(header).server;
  return outcome;
}
