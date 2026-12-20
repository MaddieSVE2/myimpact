import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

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
import { sameDatabase, scratchDatabaseUrl } from "../src/scripts/_backup-utils.js";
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
