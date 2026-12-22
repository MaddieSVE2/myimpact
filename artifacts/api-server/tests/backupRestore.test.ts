import { describe, it, expect, vi, beforeEach, afterEach, afterAll } from "vitest";

const { send, selectRows, execute } = vi.hoisted(() => ({
  send: vi.fn(),
  selectRows: vi.fn(),
  execute: vi.fn(),
}));
vi.mock("../src/lib/resend.js", () => ({
  getUncachableResendClient: vi.fn().mockResolvedValue({
    client: { emails: { send } },
    fromEmail: "from@example.invalid",
  }),
}));
vi.mock("@workspace/db", () => ({
  aiAlertStateTable: { key: "key" },
  db: {
    select: () => ({ from: () => ({ where: () => selectRows() }) }),
    execute,
  },
}));

import { backupAlertRecipients, backupTakenAt, newestBackup, sendBackupAlert } from "../src/jobs/databaseBackup.js";
import { BACKUP_STALE_AFTER_MS, isBackupStale, warnIfBackupStale } from "../src/jobs/backupWatch.js";
import { mkdtempSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import path from "path";
import { Readable } from "stream";
import { gzipSync } from "zlib";
import {
  dumpVersions,
  isOlderServerOnlyError,
  psqlErrorMessage,
  restoreDump,
  sameDatabase,
  scratchDatabaseUrl,
} from "../src/scripts/_backup-utils.js";
import { ADMIN_NOTIFICATION_EMAILS } from "../src/lib/adminEmails.js";

const HOUR = 60 * 60 * 1000;
const SUCCESS_KEY = "scheduled_job:database-backup:success";
const ALERT_KEY = "scheduled_job:database-backup:stale-alert";
const now = new Date("2026-12-20T12:00:00Z");
const hoursAgo = (h: number) => new Date(now.getTime() - h * HOUR);

beforeEach(() => {
  send.mockResolvedValue({ data: { id: "sent" }, error: null });
  execute.mockResolvedValue(undefined);
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

describe("picking a backup", () => {
  const dir = ".private/backups/prod-daily/";
  const names = [
    `${dir}myimpact-prod-2026-12-18T0205.sql.gz`,
    `${dir}myimpact-prod-2026-12-20T0207.sql.gz`,
    `${dir}myimpact-prod-2026-12-19T0205.sql.gz`,
    `${dir}notes.txt`,
    `${dir}zz-not-a-backup.sql.gz`,
  ];

  it("takes the newest daily backup and ignores other files", () => {
    expect(newestBackup(names)).toBe(`${dir}myimpact-prod-2026-12-20T0207.sql.gz`);
    expect(newestBackup([`${dir}notes.txt`])).toBeNull();
    expect(newestBackup([])).toBeNull();
  });

  it("reads when a backup was taken from its name", () => {
    expect(backupTakenAt(`${dir}myimpact-prod-2026-12-20T0207.sql.gz`)?.toISOString()).toBe("2026-12-20T02:07:00.000Z");
    expect(backupTakenAt(`${dir}notes.txt`)).toBeNull();
    expect(backupTakenAt(`${dir}myimpact-prod-latest.sql.gz`)).toBeNull();
  });
});

describe("the database a restore test may use", () => {
  const dev = "postgresql://owner:secret@ep-cool-name-123.eu-west-2.aws.neon.tech/neondb?sslmode=require";

  it("points the scratch database at the same server, keeping credentials and options", () => {
    expect(scratchDatabaseUrl(dev, "restore_test_1")).toBe(
      "postgresql://owner:secret@ep-cool-name-123.eu-west-2.aws.neon.tech/restore_test_1?sslmode=require",
    );
  });

  it("recognises the same database however it is addressed", () => {
    expect(sameDatabase(dev, dev)).toBe(true);
    expect(sameDatabase(dev, "postgres://other:pw@EP-COOL-NAME-123.eu-west-2.aws.neon.tech:5432/neondb")).toBe(true);
    expect(sameDatabase(dev, "postgresql://owner:secret@ep-cool-name-123-pooler.eu-west-2.aws.neon.tech/neondb")).toBe(true);
  });

  it("tells different databases and servers apart", () => {
    expect(sameDatabase(dev, scratchDatabaseUrl(dev, "restore_test_1"))).toBe(false);
    expect(sameDatabase(dev, "postgresql://owner:secret@ep-other-456.eu-west-2.aws.neon.tech/neondb")).toBe(false);
    expect(sameDatabase(dev, "postgresql://owner:secret@ep-cool-name-123.eu-west-2.aws.neon.tech:6543/neondb")).toBe(false);
  });
});

describe("reading a restore's errors", () => {
  it("reads the versions from a dump's header", () => {
    const header = "--\n-- PostgreSQL database dump\n--\n\n-- Dumped from database version 17.12 (abc123)\n-- Dumped by pg_dump version 17.12\n\nSET x = 1;\n";
    expect(dumpVersions(header)).toEqual({ server: "17.12", pgDump: "17.12" });
    expect(dumpVersions("SET x = 1;")).toEqual({ server: null, pgDump: null });
  });

  it("picks out psql's error lines and nothing else", () => {
    expect(psqlErrorMessage('ERROR:  unrecognized parameter "pg_attver"')).toBe('unrecognized parameter "pg_attver"');
    expect(psqlErrorMessage('psql:<stdin>:412: ERROR:  relation "users" does not exist')).toBe('relation "users" does not exist');
    expect(psqlErrorMessage("FATAL:  terminating connection")).toBe("terminating connection");
    expect(psqlErrorMessage('LINE 1: ALTER TABLE "public"."users"')).toBeNull();
    expect(psqlErrorMessage("psql: error: connection to server failed")).toBeNull();
    expect(psqlErrorMessage("NOTICE:  table does not exist, skipping")).toBeNull();
  });

  it("only forgives the option an older server does not know", () => {
    expect(isOlderServerOnlyError('unrecognized parameter "pg_attver"')).toBe(true);
    expect(isOlderServerOnlyError('unrecognized parameter "fillfactor2"')).toBe(false);
    expect(isOlderServerOnlyError('relation "users" does not exist')).toBe(false);
    expect(isOlderServerOnlyError('unrecognized configuration parameter "transaction_timeout"')).toBe(false);
  });

  describe("restoreDump", () => {
    // Stands in for psql: reads the whole dump, then writes the given lines
    // to stderr and exits with the given code.
    const dir = mkdtempSync(path.join(tmpdir(), "restore-test-"));
    const fake = path.join(dir, "fake-psql.cjs");
    writeFileSync(
      fake,
      `const [lines, code] = [JSON.parse(process.argv[2]), Number(process.argv[3])];
let bytes = 0;
process.stdin.on("data", (c) => { bytes += c.length; });
process.stdin.on("end", () => {
  process.stderr.write(lines.map((l) => l.replace("{bytes}", String(bytes))).join("\\n") + "\\n", () => process.exit(code));
});`,
    );
    const dump =
      "-- Dumped from database version 17.12\n-- Dumped by pg_dump version 17.12\n" + "INSERT INTO t VALUES (1);\n".repeat(5000);
    const run = (stderrLines: string[], exitCode = 0) =>
      restoreDump("postgres://unused/db", Readable.from([gzipSync(dump)]), [
        process.execPath,
        fake,
        JSON.stringify(stderrLines),
        String(exitCode),
      ]);

    it("counts the statements an older server refused apart from real errors", async () => {
      const attver = 'ERROR:  unrecognized parameter "pg_attver"';
      expect(await run([attver, attver, attver])).toEqual({
        olderServerOnly: 3,
        unexpected: 0,
        firstUnexpected: null,
        dumpedFrom: "17.12",
      });
    });

    it("reports any other error, keeping the first as the cause", async () => {
      const outcome = await run([
        'ERROR:  unrecognized parameter "pg_attver"',
        'ERROR:  relation "public.users" does not exist',
        'LINE 1: COPY "public"."users" FROM stdin;',
        'ERROR:  syntax error at or near "someone"',
      ]);
      expect(outcome).toMatchObject({
        olderServerOnly: 1,
        unexpected: 2,
        firstUnexpected: 'relation "public.users" does not exist',
      });
    });

    it("is clean when psql reports nothing", async () => {
      expect(await run(["NOTICE:  nothing to see"])).toMatchObject({ olderServerOnly: 0, unexpected: 0, dumpedFrom: "17.12" });
    });

    it("feeds psql the whole unzipped dump", async () => {
      const outcome = await run(["ERROR:  got {bytes} bytes"]);
      expect(outcome.firstUnexpected).toBe(`got ${Buffer.byteLength(dump)} bytes`);
    });

    it("fails when psql itself fails", async () => {
      await expect(run(["psql: error: connection to server failed"], 2)).rejects.toThrow(
        /psql exited with 2: psql: error: connection to server failed/,
      );
    });

    it("says so when psql is not installed", async () => {
      await expect(
        restoreDump("postgres://unused/db", Readable.from([gzipSync(dump)]), [path.join(dir, "no-such-psql")]),
      ).rejects.toThrow(/psql is not installed here/);
    });

    afterAll(() => rmSync(dir, { recursive: true, force: true }));
  });
});

describe("backup alerts", () => {
  it("go to BACKUP_NOTIFY_EMAIL, or the team inboxes when it is not set", () => {
    expect(backupAlertRecipients({ BACKUP_NOTIFY_EMAIL: " ops@example.org " })).toBe("ops@example.org");
    expect(backupAlertRecipients({})).toEqual(ADMIN_NOTIFICATION_EMAILS);
    expect(backupAlertRecipients({ BACKUP_NOTIFY_EMAIL: "" })).toEqual(ADMIN_NOTIFICATION_EMAILS);
  });

  it("report a send that Resend refused as not sent", async () => {
    expect(await sendBackupAlert("s", "t")).toBe(true);
    send.mockResolvedValue({ data: null, error: { message: "domain not verified" } });
    expect(await sendBackupAlert("s", "t")).toBe(false);
    send.mockRejectedValue(new Error("network down"));
    expect(await sendBackupAlert("s", "t")).toBe(false);
  });
});

describe("isBackupStale", () => {
  it("is stale when no backup has ever succeeded", () => {
    expect(isBackupStale(null, now)).toBe(true);
  });
  it("allows one missed day but not two", () => {
    expect(isBackupStale(hoursAgo(30), now)).toBe(false);
    expect(isBackupStale(new Date(now.getTime() - BACKUP_STALE_AFTER_MS), now)).toBe(false);
    expect(isBackupStale(hoursAgo(49), now)).toBe(true);
  });
});

describe("warnIfBackupStale", () => {
  const state = (rows: Record<string, Date>) =>
    selectRows.mockResolvedValue(Object.entries(rows).map(([key, lastSentAt]) => ({ key, lastSentAt })));

  it("does nothing outside the published app", async () => {
    vi.stubEnv("REPLIT_DEPLOYMENT", "");
    state({});
    expect(await warnIfBackupStale(now)).toBe(false);
    expect(selectRows).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
  });

  describe("in the published app", () => {
    beforeEach(() => vi.stubEnv("REPLIT_DEPLOYMENT", "1"));

    it("stays quiet while backups are succeeding", async () => {
      state({ [SUCCESS_KEY]: hoursAgo(10) });
      expect(await warnIfBackupStale(now)).toBe(false);
      expect(send).not.toHaveBeenCalled();
    });

    it("emails once the last success is over 48 hours old, and records that it did", async () => {
      state({ [SUCCESS_KEY]: hoursAgo(60) });
      expect(await warnIfBackupStale(now)).toBe(true);
      expect(send).toHaveBeenCalledWith(
        expect.objectContaining({
          subject: "My Impact: no database backup for over 48 hours",
          text: expect.stringContaining(hoursAgo(60).toISOString()),
        }),
      );
      expect(execute).toHaveBeenCalledTimes(1);
    });

    it("emails when no backup has ever succeeded", async () => {
      state({});
      expect(await warnIfBackupStale(now)).toBe(true);
      expect(send).toHaveBeenCalledTimes(1);
    });

    it("sends at most one reminder a day", async () => {
      state({ [SUCCESS_KEY]: hoursAgo(60), [ALERT_KEY]: hoursAgo(5) });
      expect(await warnIfBackupStale(now)).toBe(true);
      expect(send).not.toHaveBeenCalled();

      state({ [SUCCESS_KEY]: hoursAgo(80), [ALERT_KEY]: hoursAgo(25) });
      expect(await warnIfBackupStale(now)).toBe(true);
      expect(send).toHaveBeenCalledTimes(1);
    });

    it("tries again next time when the email was not sent", async () => {
      state({ [SUCCESS_KEY]: hoursAgo(60) });
      send.mockResolvedValue({ data: null, error: { message: "refused" } });
      expect(await warnIfBackupStale(now)).toBe(true);
      expect(execute).not.toHaveBeenCalled();
    });

    it("never throws, so the scheduler call still answers", async () => {
      selectRows.mockRejectedValue(new Error("database unreachable"));
      expect(await warnIfBackupStale(now)).toBe(false);
    });
  });
});
