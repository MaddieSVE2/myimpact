import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useLocation, useSearch } from "wouter";
import { motion, AnimatePresence } from "framer-motion";
import {
  ArrowLeft,
  ArrowRight,
  Download,
  Share2,
  X,
  Sparkles,
  Loader2,
  Coins,
  Clock,
  Film,
  RotateCcw,
  RectangleVertical,
  RectangleHorizontal,
  Music,
  Volume2,
  VolumeX,
  BookOpen,
} from "lucide-react";
import { useGetAnnualRecap, getGetAnnualRecapQueryKey } from "@workspace/api-client-react";
import { useAuth } from "@/lib/auth-context";
import { useToast } from "@/hooks/use-toast";
import { formatCurrency, formatNumber } from "@/lib/utils";
import {
  getRecapYear,
  markRecapViewed,
  getShowMoneyPref,
  setShowMoneyPref as persistShowMoney,
  getShowJournalPref,
  setShowJournalPref as persistShowJournal,
  formatTopActivityMetric,
} from "@/lib/recap-utils";
import {
  buildRecapVideo,
  buildRecapPoster,
  isVideoExportSupported,
  type RecapVideoData,
  type RecapVideoFormat,
} from "@/lib/recap-video";
import { BASE } from "@/lib/api";
import { track, ANALYTICS_EVENTS } from "@/lib/analytics";

const RECAP_MUSIC_URL = `${BASE}/audio/recap-theme.mp3`;


async function loadLogoImage(): Promise<HTMLImageElement> {
  const res = await fetch(`${BASE}/images/myimpact.png`);
  const blob = await res.blob();
  const dataUrl: string = await new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = reject;
    reader.readAsDataURL(blob);
  });
  return await new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = reject;
    img.src = dataUrl;
  });
}

type StepKind =
  | "intro"
  | "totalValue"
  | "totalHours"
  | "topSdg"
  | "topActivity"
  | "skills"
  | "biggestSession"
  | "journalHighlight"
  | "shareCard";

interface StepDef {
  kind: StepKind;
  enabled: boolean;
}

function StepDots({ steps, current }: { steps: StepDef[]; current: number }) {
  return (
    <div style={{ display: "flex", gap: 6, padding: "12px 16px", justifyContent: "center" }}>
      {steps.map((_, i) => (
        <div
          key={i}
          style={{
            flex: 1,
            maxWidth: 60,
            height: 3,
            borderRadius: 2,
            background: i <= current ? "#e8622a" : "rgba(255,255,255,0.2)",
            transition: "background 0.3s",
          }}
        />
      ))}
    </div>
  );
}

function StepShell({
  children,
  bg,
}: {
  children: React.ReactNode;
  bg?: string;
}) {
  return (
    <motion.div
      initial={{ opacity: 0, y: 24 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, y: -24 }}
      transition={{ duration: 0.45, ease: [0.22, 1, 0.36, 1] }}
      style={{
        flex: 1,
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        justifyContent: "center",
        padding: "32px 24px",
        textAlign: "center",
        background: bg ?? "transparent",
        color: "white",
      }}
    >
      {children}
    </motion.div>
  );
}

function StepLabel({ children }: { children: React.ReactNode }) {
  return (
    <p
      style={{
        fontSize: 12,
        fontWeight: 800,
        letterSpacing: 2.5,
        textTransform: "uppercase",
        color: "rgba(255,255,255,0.55)",
        margin: 0,
        marginBottom: 16,
      }}
    >
      {children}
    </p>
  );
}

function HugeFigure({ children, color = "#ffffff" }: { children: React.ReactNode; color?: string }) {
  return (
    <p
      style={{
        fontSize: "clamp(56px, 14vw, 128px)",
        fontWeight: 900,
        color,
        margin: 0,
        lineHeight: 0.95,
        letterSpacing: -3,
        fontFamily: "'Outfit', 'Inter', sans-serif",
      }}
    >
      {children}
    </p>
  );
}

function StepCaption({ children }: { children: React.ReactNode }) {
  return (
    <p
      style={{
        fontSize: 18,
        color: "rgba(255,255,255,0.75)",
        margin: "20px auto 0",
        lineHeight: 1.5,
        maxWidth: 460,
        fontWeight: 500,
      }}
    >
      {children}
    </p>
  );
}

export default function AnnualRecap() {
  const [, setLocation] = useLocation();
  const search = useSearch();
  const { user, isLoggedIn, isLoading: authLoading } = useAuth();

  const yearFromQuery = useMemo(() => {
    const params = new URLSearchParams(search);
    const y = params.get("year");
    if (y) {
      const n = parseInt(y, 10);
      if (!isNaN(n)) return n;
    }
    return getRecapYear();
  }, [search]);

  const [showMoney, setShowMoneyState] = useState<boolean>(getShowMoneyPref());
  const setShowMoney = (v: boolean) => {
    setShowMoneyState(v);
    persistShowMoney(v);
  };

  const [showJournal, setShowJournalState] = useState<boolean>(getShowJournalPref());
  const setShowJournal = (v: boolean) => {
    setShowJournalState(v);
    persistShowJournal(v);
  };

  const [stepIndex, setStepIndex] = useState(0);
  const [logoImage, setLogoImage] = useState<HTMLImageElement | null>(null);
  const [generating, setGenerating] = useState(false);
  const [progress, setProgress] = useState(0);
  const [videoFormat, setVideoFormat] = useState<RecapVideoFormat>("portrait");
  const [musicEnabled, setMusicEnabled] = useState<boolean>(true);
  const [previewMuted, setPreviewMuted] = useState<boolean>(true);
  const videoSupported = useMemo(() => isVideoExportSupported(), []);
  const { toast } = useToast();
  const lastVideoRef = useRef<{
    blob: Blob;
    extension: string;
    posterBlob: Blob | null;
    year: number;
    format: RecapVideoFormat;
    hasAudio: boolean;
  } | null>(null);
  const [videoUrl, setVideoUrl] = useState<string | null>(null);
  const videoUrlRef = useRef<string | null>(null);
  const [videoStale, setVideoStale] = useState(false);
  const [generatedConfig, setGeneratedConfig] = useState<{
    showMoney: boolean;
    format: RecapVideoFormat;
    musicEnabled: boolean;
    hasAudio: boolean;
  } | null>(null);

  const { data: recap, isLoading, isError, refetch } = useGetAnnualRecap(yearFromQuery, {
    query: { enabled: isLoggedIn, queryKey: getGetAnnualRecapQueryKey(yearFromQuery) },
  });

  useEffect(() => {
    loadLogoImage().then(setLogoImage).catch(() => {});
  }, []);

  const trackedRecapYearRef = useRef<number | null>(null);
  useEffect(() => {
    if (!recap) return;
    markRecapViewed(yearFromQuery);
    if (trackedRecapYearRef.current !== recap.year) {
      trackedRecapYearRef.current = recap.year;
      const skillsRaw = (recap as { skillsDeveloped?: unknown[] }).skillsDeveloped;
      track(ANALYTICS_EVENTS.RECAP_OPENED, {
        year: recap.year,
        show_money: showMoney,
        show_journal: showJournal,
        has_journal: !!recap.journalHighlight,
        skills_count: Array.isArray(skillsRaw) ? skillsRaw.length : 0,
      });
    }
  }, [recap, yearFromQuery, showMoney, showJournal]);

  const skillsDeveloped = useMemo(() => {
    const raw = (recap as { skillsDeveloped?: Array<{ skill: string; hours: number; activities: number }> } | undefined)?.skillsDeveloped;
    return Array.isArray(raw) ? raw : [];
  }, [recap]);

  const steps: StepDef[] = useMemo(() => {
    if (!recap) return [];
    const all: StepDef[] = [
      { kind: "intro", enabled: true },
      { kind: "totalValue", enabled: recap.hasEnoughActivity && showMoney },
      { kind: "totalHours", enabled: recap.totalHours > 0 },
      { kind: "topSdg", enabled: !!recap.topSdg },
      { kind: "topActivity", enabled: !!recap.topActivity },
      { kind: "skills", enabled: skillsDeveloped.length > 0 },
      { kind: "biggestSession", enabled: !!recap.biggestSession && (recap.recordCount ?? 0) > 1 },
      { kind: "journalHighlight", enabled: !!recap.journalHighlight && showJournal },
      { kind: "shareCard", enabled: true },
    ];
    return all.filter((s) => s.enabled);
  }, [recap, showMoney, showJournal, skillsDeveloped]);

  useEffect(() => {
    if (stepIndex >= steps.length && steps.length > 0) {
      setStepIndex(steps.length - 1);
    }
  }, [steps.length, stepIndex]);

  const advance = () => {
    if (stepIndex < steps.length - 1) setStepIndex((i) => i + 1);
  };
  const back = () => {
    if (stepIndex > 0) setStepIndex((i) => i - 1);
  };

  const close = () => {
    markRecapViewed(yearFromQuery);
    setLocation("/");
  };

  // Mark video stale if money toggle, format, or music setting changes after generation
  useEffect(() => {
    if (!generatedConfig) return;
    const isStale =
      generatedConfig.showMoney !== showMoney ||
      generatedConfig.format !== videoFormat ||
      generatedConfig.musicEnabled !== musicEnabled;
    setVideoStale(isStale);
  }, [showMoney, videoFormat, musicEnabled, generatedConfig]);

  // Auto-generate the video when reaching the share step
  const currentStepKind = steps[stepIndex]?.kind;
  useEffect(() => {
    if (!recap) return;
    if (currentStepKind !== "shareCard") return;
    if (!videoSupported) return;
    if (generating) return;
    if (videoUrl && !videoStale) return;
    ensureVideo(videoStale);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentStepKind, recap, videoSupported]);

  // Cleanup object URL on unmount
  useEffect(() => {
    return () => {
      const url = videoUrlRef.current;
      if (url) {
        try { URL.revokeObjectURL(url); } catch { /* noop */ }
        videoUrlRef.current = null;
      }
    };
  }, []);

  // Keyboard navigation
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.key === "ArrowRight" || e.key === " ") {
        e.preventDefault();
        advance();
      } else if (e.key === "ArrowLeft") {
        e.preventDefault();
        back();
      } else if (e.key === "Escape") {
        close();
      }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stepIndex, steps.length]);

  if (authLoading) {
    return (
      <div className="flex items-center justify-center min-h-screen">
        <Loader2 className="w-8 h-8 animate-spin text-muted-foreground" />
      </div>
    );
  }

  if (!isLoggedIn) {
    return (
      <div className="max-w-md mx-auto px-4 py-20 text-center">
        <Sparkles className="w-10 h-10 mx-auto text-primary mb-4" />
        <h1 className="text-2xl font-display font-bold mb-2">Your year in impact</h1>
        <p className="text-muted-foreground mb-6">Log in or create an account to see your recap.</p>
        <Link
          href="/login"
          className="inline-flex items-center justify-center px-6 py-2.5 rounded-md bg-primary text-white text-sm font-semibold hover:bg-primary/90"
        >
          Log in
        </Link>
      </div>
    );
  }

  if (isLoading) {
    return (
      <div className="min-h-screen flex flex-col items-center justify-center" style={{ background: "#1a2e3a", color: "white" }}>
        <Sparkles className="w-10 h-10 text-[#e8622a] mb-4 animate-pulse" />
        <p className="text-base text-white/70">Putting your year together…</p>
      </div>
    );
  }

  if (isError || !recap) {
    return (
      <div className="min-h-screen flex flex-col items-center justify-center px-6 text-center" style={{ background: "#1a2e3a", color: "white" }}>
        <p className="text-base text-white/80 mb-4">Could not load your recap. Please try again.</p>
        <button onClick={() => refetch()} className="px-5 py-2 rounded-md bg-[#e8622a] text-white font-semibold">
          Try again
        </button>
      </div>
    );
  }

  // Empty story: not enough records
  if (!recap.hasEnoughActivity) {
    return (
      <div className="min-h-screen flex flex-col" style={{ background: "#1a2e3a", color: "white" }}>
        <div className="flex items-center justify-between px-4 py-3 border-b border-white/10">
          <p className="text-sm font-bold tracking-widest text-white/60 uppercase">Your story so far</p>
          <button onClick={close} aria-label="Close" className="p-2 rounded-full hover:bg-white/10">
            <X size={18} />
          </button>
        </div>
        <div className="flex-1 flex flex-col items-center justify-center text-center px-6 py-12">
          <Sparkles className="w-12 h-12 text-[#e8622a] mb-6" />
          <h2 className="text-3xl sm:text-4xl font-display font-bold mb-3" style={{ letterSpacing: -1 }}>
            {recap.lifetimeRecordCount === 0 ? "Your story is just beginning" : "Not quite enough yet"}
          </h2>
          <p className="text-white/70 max-w-md mb-2 leading-relaxed">
            {recap.lifetimeRecordCount === 0
              ? `You haven't logged any activity in ${recap.year} yet. Start now and your ${recap.year} recap will be waiting.`
              : `You have ${recap.lifetimeRecordCount} record${recap.lifetimeRecordCount === 1 ? "" : "s"} so far, keep going to unlock a full annual recap.`}
          </p>
          {recap.firstRecordAt ? (
            <p className="text-white/40 text-sm mb-8">
              You joined My Impact on {new Date(recap.firstRecordAt).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" })}.
            </p>
          ) : null}
          <Link
            href="/wizard/actions"
            className="inline-flex items-center gap-2 px-6 py-3 rounded-full text-white font-semibold"
            style={{ background: "#e8622a" }}
          >
            Calculate my impact <ArrowRight size={16} />
          </Link>
        </div>
      </div>
    );
  }

  const step = steps[stepIndex];

  const renderStep = () => {
    if (!step) return null;
    switch (step.kind) {
      case "intro":
        return (
          <StepShell>
            <p style={{ fontSize: 13, fontWeight: 800, letterSpacing: 3, textTransform: "uppercase", color: "#e8622a", margin: 0 }}>
              {recap.year} · Year in impact
            </p>
            <h1
              style={{
                fontSize: "clamp(38px, 8vw, 72px)",
                fontWeight: 900,
                color: "white",
                margin: "16px 0 12px",
                letterSpacing: -2,
                lineHeight: 1.05,
                fontFamily: "'Fraunces', 'Outfit', serif",
              }}
            >
              {user?.displayName ? `${user.displayName.split(" ")[0]}, here's` : "Here's"} <span style={{ color: "#e8622a", fontStyle: "italic" }}>your year</span>.
            </h1>
            <StepCaption>
              {recap.recordCount} record{recap.recordCount === 1 ? "" : "s"}, {formatNumber(recap.totalHours)} hours, and a whole lot of difference.
            </StepCaption>
            <p className="text-xs text-white/40 mt-10">Tap to begin → use ← → to navigate</p>
          </StepShell>
        );
      case "totalValue":
        return (
          <StepShell>
            <StepLabel>Total social value</StepLabel>
            <HugeFigure color="#e8622a">{formatCurrency(recap.totalValue)}</HugeFigure>
            <StepCaption>
              That's the value of every hour, every act, every donation you logged in {recap.year}.
            </StepCaption>
          </StepShell>
        );
      case "totalHours":
        return (
          <StepShell>
            <StepLabel>Hours given</StepLabel>
            <HugeFigure>
              {formatNumber(recap.totalHours)}
              <span style={{ fontSize: "0.45em", marginLeft: 12, color: "rgba(255,255,255,0.55)", fontWeight: 700 }}>hrs</span>
            </HugeFigure>
            <StepCaption>
              {recap.totalHours >= 100
                ? "That's an extraordinary amount of time given to others."
                : "Every hour adds up. Yours did this year."}
            </StepCaption>
          </StepShell>
        );
      case "topSdg": {
        const sdg = recap.topSdg!;
        return (
          <StepShell>
            <StepLabel>Your top UN goal</StepLabel>
            <p
              style={{
                fontSize: "clamp(36px, 7vw, 64px)",
                fontWeight: 900,
                color: sdg.sdgColor,
                margin: 0,
                lineHeight: 1.1,
                letterSpacing: -1.5,
                maxWidth: 820,
                fontFamily: "'Outfit', 'Inter', sans-serif",
              }}
            >
              {sdg.sdg}
            </p>
            <StepCaption>
              {showMoney
                ? <>You created <strong style={{ color: "white" }}>{formatCurrency(sdg.value)}</strong> of value contributing to this goal.</>
                : <>This was the goal you contributed to most.</>}
            </StepCaption>
          </StepShell>
        );
      }
      case "topActivity": {
        const a = recap.topActivity! as NonNullable<typeof recap.topActivity> & {
          quantity?: number | null;
          unit?: string | null;
          unitLabel?: string | null;
        };
        const metric = formatTopActivityMetric(a);
        return (
          <StepShell>
            <StepLabel>Your standout activity</StepLabel>
            <p
              style={{
                fontSize: "clamp(34px, 6vw, 56px)",
                fontWeight: 900,
                color: "white",
                margin: 0,
                lineHeight: 1.15,
                letterSpacing: -1.5,
                maxWidth: 820,
                fontFamily: "'Outfit', 'Inter', sans-serif",
              }}
            >
              {a.activityName}
            </p>
            <StepCaption>
              {showMoney
                ? <><strong style={{ color: "#e8622a" }}>{formatCurrency(a.impactValue)}</strong> of value · {metric}</>
                : <><strong style={{ color: "#e8622a" }}>{metric}</strong> in {a.category.toLowerCase()}</>}
            </StepCaption>
          </StepShell>
        );
      }
      case "skills": {
        return (
          <StepShell>
            <StepLabel>Skills I've developed</StepLabel>
            <p
              style={{
                fontSize: "clamp(28px, 5vw, 44px)",
                fontWeight: 900,
                color: "white",
                margin: 0,
                lineHeight: 1.15,
                letterSpacing: -1,
                maxWidth: 700,
                fontFamily: "'Outfit', 'Inter', sans-serif",
              }}
            >
              What your {recap.year} activities built
            </p>
            <div
              style={{
                display: "flex",
                flexWrap: "wrap",
                justifyContent: "center",
                gap: 12,
                marginTop: 28,
                maxWidth: 640,
              }}
              data-testid="recap-skills-list"
            >
              {skillsDeveloped.map((item, idx) => (
                <span
                  key={item.skill}
                  style={{
                    padding: "10px 20px",
                    borderRadius: 999,
                    fontSize: "clamp(15px, 2.4vw, 18px)",
                    fontWeight: 700,
                    color: "white",
                    background: idx < 2 ? "rgba(232,98,42,0.22)" : "rgba(255,255,255,0.08)",
                    border: idx < 2 ? "1px solid rgba(232,98,42,0.75)" : "1px solid rgba(255,255,255,0.2)",
                  }}
                >
                  {item.skill}
                </span>
              ))}
            </div>
            <StepCaption>
              {recap.totalHours > 0
                ? <>Transferable skills strengthened across <strong style={{ color: "white" }}>{formatNumber(recap.totalHours)} hours</strong> of giving back.</>
                : <>Transferable skills strengthened through your community activities.</>}
            </StepCaption>
          </StepShell>
        );
      }
      case "biggestSession": {
        const b = recap.biggestSession!;
        const dateLabel = new Date(b.createdAt).toLocaleDateString("en-GB", { month: "long", year: "numeric" });
        return (
          <StepShell>
            <StepLabel>Biggest single record</StepLabel>
            <p
              style={{
                fontSize: "clamp(28px, 5vw, 48px)",
                fontWeight: 800,
                color: "white",
                margin: 0,
                lineHeight: 1.2,
                letterSpacing: -1,
                maxWidth: 760,
                fontFamily: "'Outfit', 'Inter', sans-serif",
              }}
            >
              {b.period ? b.period : b.name}
            </p>
            <p style={{ marginTop: 16, color: "rgba(255,255,255,0.55)", fontSize: 14 }}>{dateLabel}</p>
            {showMoney ? (
              <HugeFigure color="#e8622a">{formatCurrency(b.totalValue)}</HugeFigure>
            ) : (
              <HugeFigure>
                {formatNumber(b.totalHours)}
                <span style={{ fontSize: "0.45em", marginLeft: 12, color: "rgba(255,255,255,0.55)", fontWeight: 700 }}>hrs</span>
              </HugeFigure>
            )}
          </StepShell>
        );
      }
      case "journalHighlight": {
        const j = recap.journalHighlight!;
        const dateLabel = new Date(j.createdAt).toLocaleDateString("en-GB", { month: "long", year: "numeric" });
        return (
          <StepShell>
            <StepLabel>In your own words</StepLabel>
            <p
              style={{
                fontSize: "clamp(20px, 3vw, 28px)",
                fontWeight: 500,
                color: "white",
                margin: 0,
                lineHeight: 1.5,
                maxWidth: 720,
                fontStyle: "italic",
                fontFamily: "'Fraunces', 'Outfit', serif",
              }}
            >
              "{j.text}"
            </p>
            <p style={{ marginTop: 24, color: "rgba(255,255,255,0.55)", fontSize: 14 }}>From your journal · {dateLabel}</p>
          </StepShell>
        );
      }
      case "shareCard": {
        const isLandscape = videoFormat === "landscape";
        const previewHasAudio = !videoStale && !!generatedConfig?.hasAudio;
        return (
          <StepShell>
            <StepLabel>Share your year</StepLabel>

            {/* Format & music controls */}
            {videoSupported ? (
              <div
                style={{
                  display: "flex",
                  flexWrap: "wrap",
                  gap: 8,
                  justifyContent: "center",
                  alignItems: "center",
                  marginBottom: 14,
                }}
              >
                <div
                  role="group"
                  aria-label="Video shape"
                  style={{
                    display: "inline-flex",
                    padding: 3,
                    borderRadius: 999,
                    background: "rgba(255,255,255,0.08)",
                    border: "1px solid rgba(255,255,255,0.12)",
                  }}
                >
                  <button
                    type="button"
                    disabled={generating}
                    onClick={() => setVideoFormat("portrait")}
                    className="inline-flex items-center gap-1.5 text-xs font-semibold px-3 py-1.5 rounded-full transition-colors disabled:opacity-50"
                    style={{
                      background: !isLandscape ? "#e8622a" : "transparent",
                      color: !isLandscape ? "#ffffff" : "rgba(255,255,255,0.72)",
                    }}
                    aria-pressed={!isLandscape}
                    data-testid="button-format-portrait"
                  >
                    <RectangleVertical size={13} /> Portrait (9:16)
                  </button>
                  <button
                    type="button"
                    disabled={generating}
                    onClick={() => setVideoFormat("landscape")}
                    className="inline-flex items-center gap-1.5 text-xs font-semibold px-3 py-1.5 rounded-full transition-colors disabled:opacity-50"
                    style={{
                      background: isLandscape ? "#e8622a" : "transparent",
                      color: isLandscape ? "#ffffff" : "rgba(255,255,255,0.72)",
                    }}
                    aria-pressed={isLandscape}
                    data-testid="button-format-landscape"
                  >
                    <RectangleHorizontal size={13} /> LinkedIn (16:9)
                  </button>
                </div>

                <button
                  type="button"
                  disabled={generating}
                  onClick={() => setMusicEnabled((v) => !v)}
                  className="inline-flex items-center gap-1.5 text-xs font-semibold px-3 py-1.5 rounded-full border transition-colors disabled:opacity-50"
                  style={{
                    background: musicEnabled ? "rgba(232,98,42,0.18)" : "rgba(255,255,255,0.08)",
                    borderColor: musicEnabled ? "rgba(232,98,42,0.5)" : "rgba(255,255,255,0.14)",
                    color: musicEnabled ? "#ffffff" : "rgba(255,255,255,0.68)",
                  }}
                  aria-pressed={musicEnabled}
                  data-testid="button-toggle-music"
                >
                  {musicEnabled ? <Music size={13} /> : <VolumeX size={13} />}
                  {musicEnabled ? "Music on" : "Music off"}
                </button>
              </div>
            ) : null}

            <div
              style={{
                width: isLandscape ? "min(480px, 88vw)" : "min(250px, 64vw)",
                aspectRatio: isLandscape ? "16 / 9" : "9 / 16",
                borderRadius: isLandscape ? 16 : 20,
                background: "linear-gradient(160deg, #1a2e3a 0%, #243b4a 60%, rgba(232,98,42,0.4) 140%)",
                border: "1px solid rgba(255,255,255,0.12)",
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                marginTop: 4,
                position: "relative",
                overflow: "hidden",
                transition: "width 0.25s ease, aspect-ratio 0.25s ease",
              }}
              data-testid="recap-video-preview"
              data-format={videoFormat}
            >
              {videoUrl && !generating ? (
                <>
                  <video
                    src={videoUrl}
                    autoPlay
                    loop
                    muted={previewMuted}
                    playsInline
                    controls={false}
                    style={{
                      position: "absolute",
                      inset: 0,
                      width: "100%",
                      height: "100%",
                      objectFit: "cover",
                      display: "block",
                    }}
                    data-testid="video-recap-player"
                  />
                  {previewHasAudio ? (
                    <button
                      type="button"
                      onClick={() => setPreviewMuted((m) => !m)}
                      aria-label={previewMuted ? "Unmute preview" : "Mute preview"}
                      title={previewMuted ? "Unmute preview" : "Mute preview"}
                      className="inline-flex items-center justify-center rounded-full text-white transition-colors"
                      style={{
                        position: "absolute",
                        bottom: 10,
                        right: 10,
                        width: 34,
                        height: 34,
                        background: "rgba(26,46,58,0.78)",
                        border: "1px solid rgba(255,255,255,0.22)",
                        zIndex: 2,
                      }}
                      data-testid="button-preview-audio"
                    >
                      {previewMuted ? <VolumeX size={15} /> : <Volume2 size={15} />}
                    </button>
                  ) : null}
                  {videoStale ? (
                    <div
                      style={{
                        position: "absolute",
                        inset: 0,
                        background: "rgba(26,46,58,0.78)",
                        display: "flex",
                        flexDirection: "column",
                        alignItems: "center",
                        justifyContent: "center",
                        textAlign: "center",
                        padding: 18,
                        zIndex: 3,
                      }}
                    >
                      <RotateCcw size={26} color="#e8622a" style={{ marginBottom: 10 }} />
                      <p style={{ fontSize: 14, fontWeight: 700, color: "white", margin: 0 }}>
                        Preview is out of date
                      </p>
                      <p style={{ fontSize: 12, color: "rgba(255,255,255,0.72)", margin: "6px 0 0", lineHeight: 1.4, maxWidth: 260 }}>
                        You changed the video settings. Regenerate to render the {isLandscape ? "LinkedIn (16:9)" : "portrait (9:16)"} version{musicEnabled ? " with music" : " without music"}.
                      </p>
                    </div>
                  ) : null}
                </>
              ) : (
                <>
                  <div
                    aria-hidden="true"
                    style={{
                      position: "absolute",
                      top: -40,
                      right: -40,
                      width: 180,
                      height: 180,
                      borderRadius: "50%",
                      background: "radial-gradient(circle, rgba(232,98,42,0.55) 0%, transparent 70%)",
                    }}
                  />
                  <div style={{ textAlign: "center", padding: 24, zIndex: 1 }}>
                    <Film size={36} color="#e8622a" style={{ margin: "0 auto 12px" }} />
                    <p style={{ fontSize: 13, fontWeight: 800, letterSpacing: 2, textTransform: "uppercase", color: "rgba(255,255,255,0.6)", margin: 0 }}>
                      {recap.year} recap
                    </p>
                    <p style={{ fontSize: 18, fontWeight: 800, color: "white", marginTop: 6, lineHeight: 1.2 }}>
                      {generating ? "Rendering your year…" : "Your year, ready to share"}
                    </p>
                    <p style={{ fontSize: 12, color: "rgba(255,255,255,0.6)", marginTop: 8, lineHeight: 1.4 }}>
                      {isLandscape
                        ? "~12s widescreen video for LinkedIn and web"
                        : "~12s portrait video for Stories, WhatsApp and more"}
                    </p>
                  </div>
                </>
              )}
            </div>

            {generating ? (
              <div style={{ marginTop: 22, width: "min(320px, 80vw)" }}>
                <p className="text-sm text-white/80 mb-2 flex items-center justify-center gap-2">
                  <Loader2 className="w-4 h-4 animate-spin" /> Generating your video…
                </p>
                <div style={{ height: 6, borderRadius: 3, background: "rgba(255,255,255,0.12)", overflow: "hidden" }}>
                  <div
                    style={{
                      height: "100%",
                      width: `${Math.round(progress * 100)}%`,
                      background: "#e8622a",
                      transition: "width 0.15s linear",
                    }}
                  />
                </div>
                <p className="text-xs text-white/40 mt-2 text-center">Recording happens in real time, about 15 seconds.</p>
              </div>
            ) : !videoSupported ? (
              <div style={{ marginTop: 22, maxWidth: 340, textAlign: "center" }}>
                <p className="text-sm text-white/80">
                  Video sharing isn't supported on this browser, try Chrome or Safari.
                </p>
              </div>
            ) : (
              <div style={{ display: "flex", gap: 12, marginTop: 22, flexWrap: "wrap", justifyContent: "center" }}>
                {videoStale ? (
                  <button
                    onClick={() => ensureVideo(true)}
                    className="inline-flex items-center gap-2 px-5 py-2.5 rounded-full font-semibold text-sm text-white"
                    style={{ background: "#e8622a" }}
                    data-testid="button-regenerate-video"
                  >
                    <RotateCcw size={16} /> Regenerate video
                  </button>
                ) : (
                  <>
                    <button
                      onClick={handleShareVideo}
                      disabled={!videoUrl}
                      className="inline-flex items-center gap-2 px-5 py-2.5 rounded-full font-semibold text-sm text-white disabled:opacity-50 disabled:cursor-not-allowed"
                      style={{ background: "#e8622a" }}
                      data-testid="button-share-video"
                    >
                      <Share2 size={16} /> Share video
                    </button>
                    <button
                      onClick={handleDownloadVideo}
                      disabled={!videoUrl}
                      className="inline-flex items-center gap-2 px-5 py-2.5 rounded-full font-semibold text-sm text-white border border-white/20 hover:bg-white/10 disabled:opacity-50 disabled:cursor-not-allowed"
                      data-testid="button-download-video"
                    >
                      <Download size={16} /> Download video
                    </button>
                  </>
                )}
              </div>
            )}
            <p className="text-xs text-white/40 mt-4">All caught up · close to return home</p>
          </StepShell>
        );
      }
      default:
        return null;
    }
  };

  function buildVideoData(): RecapVideoData {
    return {
      year: recap!.year,
      displayName: user?.displayName ?? null,
      showMoney,
      totalValue: recap!.totalValue,
      totalHours: recap!.totalHours,
      recordCount: recap!.recordCount,
      topSdg: recap!.topSdg
        ? { name: recap!.topSdg.sdg, color: recap!.topSdg.sdgColor }
        : null,
      topActivity: recap!.topActivity
        ? {
            name: recap!.topActivity.activityName,
            hours: recap!.topActivity.hours,
            value: recap!.topActivity.impactValue,
            category: recap!.topActivity.category,
            metricLabel: formatTopActivityMetric(
              recap!.topActivity as {
                hours: number;
                quantity?: number | null;
                unit?: string | null;
                unitLabel?: string | null;
              },
            ),
          }
        : null,
      skills: skillsDeveloped.map((s) => s.skill),
      biggestRecord:
        recap!.biggestSession && (recap!.recordCount ?? 0) > 1
          ? {
              title: recap!.biggestSession.period || recap!.biggestSession.name,
              dateLabel: new Date(recap!.biggestSession.createdAt).toLocaleDateString("en-GB", {
                month: "long",
                year: "numeric",
              }),
              totalValue: recap!.biggestSession.totalValue,
              totalHours: recap!.biggestSession.totalHours,
            }
          : null,
      appUrl: "myimpact.uk",
      logoImage,
    };
  }

  function buildShareCaption(): string {
    const origin = typeof window !== "undefined" ? window.location.origin : "";
    return showMoney
      ? `My ${recap!.year} on My Impact: ${formatCurrency(recap!.totalValue)} of social value across ${formatNumber(recap!.totalHours)} hours. ${origin}`
      : `My ${recap!.year} on My Impact: ${formatNumber(recap!.totalHours)} hours given. ${origin}`;
  }

  async function ensureVideo(force = false): Promise<{
    blob: Blob;
    extension: string;
    posterBlob: Blob | null;
    format: RecapVideoFormat;
    hasAudio: boolean;
  } | null> {
    if (!recap) return null;
    if (
      !force &&
      lastVideoRef.current &&
      lastVideoRef.current.year === recap.year &&
      lastVideoRef.current.format === videoFormat &&
      generatedConfig?.showMoney === showMoney &&
      generatedConfig?.musicEnabled === musicEnabled
    ) {
      return lastVideoRef.current;
    }
    const targetFormat = videoFormat;
    const targetMusic = musicEnabled;
    const targetShowMoney = showMoney;
    setGenerating(true);
    setProgress(0);
    try {
      const data = buildVideoData();
      const result = await buildRecapVideo(data, {
        format: targetFormat,
        musicUrl: targetMusic ? RECAP_MUSIC_URL : null,
        onProgress: (p) => setProgress(p),
      });
      let posterBlob: Blob | null = null;
      try {
        posterBlob = await buildRecapPoster(data, { format: targetFormat });
      } catch (err) {
        console.warn("Poster generation failed", err);
      }
      lastVideoRef.current = {
        blob: result.blob,
        extension: result.extension,
        posterBlob,
        year: recap.year,
        format: result.format,
        hasAudio: result.hasAudio,
      };
      const newUrl = URL.createObjectURL(result.blob);
      const previousUrl = videoUrlRef.current;
      videoUrlRef.current = newUrl;
      setVideoUrl(newUrl);
      if (previousUrl) {
        try { URL.revokeObjectURL(previousUrl); } catch { /* noop */ }
      }
      setGeneratedConfig({
        showMoney: targetShowMoney,
        format: targetFormat,
        musicEnabled: targetMusic,
        hasAudio: result.hasAudio,
      });
      setVideoStale(false);
      return lastVideoRef.current;
    } catch (err) {
      console.error("Video generation failed", err);
      toast({
        title: "Couldn't make your video",
        description: "Please try again, or try a different browser.",
        variant: "destructive",
      });
      return null;
    } finally {
      setGenerating(false);
    }
  }

  function downloadBlob(blob: Blob, fileName: string) {
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = fileName;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function buildFileBaseName(year: number | string, format: RecapVideoFormat): string {
    return format === "landscape" ? `my-impact-${year}-linkedin` : `my-impact-${year}`;
  }

  async function handleDownloadVideo() {
    const v = await ensureVideo();
    if (!v) return;
    const year = recap?.year ?? "recap";
    const baseName = buildFileBaseName(year, v.format);
    downloadBlob(v.blob, `${baseName}.${v.extension}`);
    track(ANALYTICS_EVENTS.RECAP_VIDEO_EXPORTED, {
      year: typeof year === "number" ? year : yearFromQuery,
      action: "download",
      format: v.format,
      show_money: showMoney,
      music_enabled: v.hasAudio,
    });
    if (v.posterBlob) {
      setTimeout(() => {
        downloadBlob(v.posterBlob!, `${baseName}-poster.jpg`);
      }, 400);
    }
    toast({
      title: "Video saved",
      description: v.posterBlob
        ? "Saved your video and a matching poster image to Downloads."
        : "Find it in your Downloads folder.",
    });
  }

  async function handleShareVideo() {
    const v = await ensureVideo();
    if (!v || !recap) return;

    const baseName = buildFileBaseName(recap.year, v.format);
    const fileName = `${baseName}.${v.extension}`;
    const fileType = v.blob.type || (v.extension === "mp4" ? "video/mp4" : "video/webm");
    const videoFile = new File([v.blob], fileName, { type: fileType });
    const posterFile = v.posterBlob
      ? new File([v.posterBlob], `${baseName}-poster.jpg`, { type: "image/jpeg" })
      : null;
    const shareText = buildShareCaption();
    const title = `My ${recap.year} in impact`;
    track(ANALYTICS_EVENTS.RECAP_VIDEO_EXPORTED, {
      year: recap.year,
      action: "share",
      format: v.format,
      show_money: showMoney,
      music_enabled: v.hasAudio,
    });

    const canShare = (files: File[]) =>
      typeof navigator !== "undefined" &&
      typeof navigator.share === "function" &&
      typeof navigator.canShare === "function" &&
      navigator.canShare({ files });

    if (posterFile && canShare([videoFile, posterFile])) {
      try {
        await navigator.share({ files: [videoFile, posterFile], text: shareText, title });
        return;
      } catch (err: unknown) {
        if (err instanceof DOMException && err.name === "AbortError") return;
        // fall through to single-file share
      }
    }

    if (canShare([videoFile])) {
      try {
        await navigator.share({ files: [videoFile], text: shareText, title });
        return;
      } catch (err: unknown) {
        if (err instanceof DOMException && err.name === "AbortError") return;
        // fall through to download
      }
    }

    downloadBlob(v.blob, fileName);
    if (v.posterBlob) {
      setTimeout(() => {
        downloadBlob(v.posterBlob!, `my-impact-${recap.year}-poster.jpg`);
      }, 400);
    }
    toast({
      title: "Video downloaded",
      description: "Direct sharing isn't available here, find the video in Downloads and share it from there.",
    });
  }

  return (
    <div
      className="fixed inset-0 z-50 flex flex-col"
      style={{ background: "#1a2e3a", color: "white" }}
    >
      {/* Header */}
      <div className="flex items-center justify-between px-3 sm:px-5 py-2.5 border-b border-white/10 flex-shrink-0">
        <p className="text-xs font-bold tracking-[0.2em] text-white/60 uppercase">
          {recap.year} recap
        </p>
        <div className="flex items-center gap-2">
          {recap.journalHighlight ? (
            <button
              onClick={() => setShowJournal(!showJournal)}
              className="inline-flex items-center gap-1.5 text-xs font-semibold px-2.5 py-1 rounded-full bg-white/8 text-white/80 hover:bg-white/15 border border-white/10"
              style={{ opacity: showJournal ? 1 : 0.65 }}
              title={showJournal ? "Journal entry included · click to exclude" : "Journal entry excluded · click to include"}
              data-testid="button-toggle-journal"
            >
              <BookOpen size={12} />
              {showJournal ? "Journal on" : "Journal off"}
            </button>
          ) : null}
          <button
            onClick={() => setShowMoney(!showMoney)}
            className="inline-flex items-center gap-1.5 text-xs font-semibold px-2.5 py-1 rounded-full bg-white/8 text-white/80 hover:bg-white/15 border border-white/10"
            title={showMoney ? "Showing £ values · click to hide" : "Showing hours only · click to show £"}
          >
            {showMoney ? <Coins size={12} /> : <Clock size={12} />}
            {showMoney ? "£ values" : "Hours only"}
          </button>
          <button
            onClick={close}
            aria-label="Close recap"
            className="p-1.5 rounded-full text-white/70 hover:bg-white/10 hover:text-white"
          >
            <X size={18} />
          </button>
        </div>
      </div>

      <StepDots steps={steps} current={stepIndex} />

      {/* Tap zones (mobile), disabled on share card step so controls remain clickable */}
      <div className="relative flex-1 flex flex-col">
        {step?.kind !== "shareCard" ? (
          <>
            <button
              onClick={back}
              aria-label="Previous"
              className="absolute left-0 top-0 bottom-0 w-1/3 z-10"
              style={{ background: "transparent" }}
            />
            <button
              onClick={advance}
              aria-label="Next"
              className="absolute right-0 top-0 bottom-0 w-2/3 z-10"
              style={{ background: "transparent" }}
            />
          </>
        ) : null}
        <AnimatePresence mode="wait">
          <div key={stepIndex} className="flex-1 flex relative" style={{ zIndex: 20 }}>
            {renderStep()}
          </div>
        </AnimatePresence>

        {/* Desktop arrows */}
        <div className="hidden sm:flex items-center justify-between px-6 pb-4 absolute bottom-0 left-0 right-0 z-20 pointer-events-none">
          <button
            onClick={back}
            disabled={stepIndex === 0}
            aria-label="Previous"
            className="pointer-events-auto p-3 rounded-full bg-white/10 hover:bg-white/20 disabled:opacity-30 disabled:cursor-not-allowed"
          >
            <ArrowLeft size={18} />
          </button>
          <button
            onClick={advance}
            disabled={stepIndex >= steps.length - 1}
            aria-label="Next"
            className="pointer-events-auto p-3 rounded-full bg-white/10 hover:bg-white/20 disabled:opacity-30 disabled:cursor-not-allowed"
          >
            <ArrowRight size={18} />
          </button>
        </div>
      </div>
    </div>
  );
}

