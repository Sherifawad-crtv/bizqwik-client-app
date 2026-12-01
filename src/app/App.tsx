import { lazy, Suspense, useCallback, useEffect, useRef, useState, type ComponentType } from "react";
import { HomeScreen } from "./components/bizqwik/HomeScreen";
import { QuickHost, type QuickKind } from "./components/bizqwik/QuickHost";
import { BottomNav, type NavItem } from "./components/bizqwik/BottomNav";
import { Fab } from "./components/bizqwik/Fab";
import { Button } from "./components/bizqwik/Sheet";
import { useBranding } from "../lib/branding";
import { useAuth } from "../lib/auth";
import { useFeedback } from "../lib/feedback";
import { syncPushOnSignIn } from "../lib/push";
import { api, errorCode, type ApiError, type GymClass, type HomeData } from "../lib/api";
import { takeHome } from "../lib/homeData";
import { readPickedLocation, savePickedLocation } from "../lib/memberLocation";

// Home is in the first download; every other screen is fetched when first
// needed (and fetched early once Home is up, so tabs still open instantly).
// The camera scanner and its QR decoder are the heaviest part of the app.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function screen<M, K extends keyof M>(load: () => Promise<M>, name: K) {
  return { load, Component: lazy(() => load().then((m) => ({ default: m[name] as unknown as ComponentType<any> }))) };
}
const screens = {
  intro: screen(() => import("./components/bizqwik/IntroScreen"), "IntroScreen"),
  location: screen(() => import("./components/bizqwik/LocationScreen"), "LocationScreen"),
  auth: screen(() => import("./components/bizqwik/AuthScreen"), "AuthScreen"),
  newPassword: screen(() => import("./components/bizqwik/NewPasswordScreen"), "NewPasswordScreen"),
  schedule: screen(() => import("./components/bizqwik/ScheduleScreen"), "ScheduleScreen"),
  bookings: screen(() => import("./components/bizqwik/MyBookings"), "MyBookings"),
  wallet: screen(() => import("./components/bizqwik/WalletScreen"), "WalletScreen"),
  prices: screen(() => import("./components/bizqwik/PricesScreen"), "PricesScreen"),
  membership: screen(() => import("./components/bizqwik/MembershipScreen"), "MembershipScreen"),
  rewards: screen(() => import("./components/bizqwik/RewardsScreen"), "RewardsScreen"),
  profile: screen(() => import("./components/bizqwik/ProfileScreen"), "ProfileScreen"),
  notifications: screen(() => import("./components/bizqwik/NotificationsScreen"), "NotificationsScreen"),
  scanner: screen(() => import("./components/bizqwik/QRScannerScreen"), "QRScannerScreen"),
};
const IntroScreen = screens.intro.Component;
const LocationScreen = screens.location.Component;
const AuthScreen = screens.auth.Component;
const NewPasswordScreen = screens.newPassword.Component;
const ScheduleScreen = screens.schedule.Component;
const MyBookings = screens.bookings.Component;
const WalletScreen = screens.wallet.Component;
const MembershipScreen = screens.membership.Component;
const PricesScreen = screens.prices.Component;
const RewardsScreen = screens.rewards.Component;
const ProfileScreen = screens.profile.Component;
const NotificationsScreen = screens.notifications.Component;
const QRScannerScreen = screens.scanner.Component;

function whenIdle(fn: () => void, timeout = 2500) {
  const ric = (window as unknown as { requestIdleCallback?: (cb: () => void, o?: { timeout: number }) => number }).requestIdleCallback;
  if (ric) ric(fn, { timeout });
  else window.setTimeout(fn, 800);
}

type Step = NavItem | "wallet" | "membership" | "rewards" | "notifications";
const NAV: NavItem[] = ["home", "schedule", "bookings", "prices", "profile"];

// `100svh` (small viewport height), not `100vh`/`min-h-screen` — on iOS
// Safari, `100vh` is measured against the viewport with the address bar
// collapsed, which is taller than what's actually visible when it's shown.
// That extra sliver was making the whole page scrollable/rubber-band even
// when no screen had enough content to need it. Locking the outer shell to
// `100svh` + `overflow-hidden` and making ONE inner region the scroll
// container (only it scrolls, and only when content actually overflows)
// fixes that at the root instead of screen-by-screen.
function Shell({ children }: { children: React.ReactNode }) {
  return (
    <div className="h-[100svh] overflow-hidden bg-white">
      <div data-scroll-root className="mx-auto max-w-[430px] h-full overflow-y-auto overscroll-contain bg-white shadow-lg">
        <Suspense fallback={<div className="min-h-full bg-white" />}>{children}</Suspense>
      </div>
    </div>
  );
}

function Splash() {
  return (
    <Shell>
      <div className="min-h-full flex items-center justify-center">
        <div className="w-10 h-10 rounded-full border-4 border-[#e5e7eb] border-t-[#1f2937] animate-spin" />
      </div>
    </Shell>
  );
}

// A tap on a push opens the app at ?open=notifications.
function openedFromPush(): boolean {
  try {
    const url = new URL(window.location.href);
    if (url.searchParams.get("open") !== "notifications") return false;
    url.searchParams.delete("open");
    window.history.replaceState(null, "", url.toString());
    return true;
  } catch {
    return false;
  }
}

function App() {
  const branding = useBranding();
  const auth = useAuth();
  const feedback = useFeedback();

  const [currentSlide, setCurrentSlide] = useState(0);
  const [introDone, setIntroDone] = useState(false);
  const [step, setStep] = useState<Step>("home");
  const [previousStep, setPreviousStep] = useState<Step | null>(null);
  // Global check-in scanner — reachable from the FAB on every tab, not just
  // from inside Bookings, so a member never has to navigate to check in.
  const [scanning, setScanning] = useState(false);
  // Quick sheets (book / plan / bookings) open over whichever screen is showing.
  const [quick, setQuick] = useState<QuickKind | null>(null);
  const [booking, setBooking] = useState<GymClass | null>(null);
  // Bumped after a booking or purchase so a list already on screen reloads.
  const [changes, setChanges] = useState(0);
  const [unread, setUnread] = useState(0);
  // Home's data. The app shows only a loading screen until it has arrived, so
  // nothing appears and then changes.
  const [home, setHome] = useState<HomeData | null>(null);
  const [homeError, setHomeError] = useState<string | null>(null);
  // Gyms with more than one location: which one this member trains at. Picked
  // before sign-in (remembered on the phone), then saved to their account.
  const locations = branding.data?.locations ?? [];
  const multiLocation = locations.length > 1;
  const [picked, setPicked] = useState<string | null>(() => readPickedLocation(branding.slug));
  const pickedValid = !!picked && locations.some((l) => l.id === picked);
  const [savedLocation, setSavedLocation] = useState<string | null>(null);
  const [savingLocation, setSavingLocation] = useState(false);
  const [changingLocation, setChangingLocation] = useState(false);

  const applyHome = useCallback((h: HomeData) => {
    setHome(h);
    setHomeError(null);
    setUnread(h.unreadNotifications ?? 0);
  }, []);
  const failHome = (e: unknown) => setHomeError(e instanceof Error ? e.message : "Couldn't load your home.");
  // A quiet refresh (after a booking, or coming back to Home): on failure the
  // screen keeps what it has.
  const refreshHome = useCallback(() => {
    api.home().then(applyHome).catch(() => {});
  }, [applyHome]);
  const retryHome = () => {
    setHomeError(null);
    api.home().then(applyHome).catch(failHome);
  };

  // "Book again" on a past booking: open the next session of the same class (or say there isn't one yet).
  const rebook = useCallback(
    async (title: string) => {
      try {
        const { classes } = await api.classes();
        const next = classes.find((c) => c.title === title && !c.booked && Date.parse(c.startsAt) > Date.now());
        if (next) setBooking(next);
        else feedback.info(`No upcoming ${title}`, "There's no session of this class on the schedule yet. Check back soon.");
      } catch (e) {
        feedback.error("Couldn't open the schedule", e instanceof Error ? e.message : "Please try again.");
      }
    },
    [feedback],
  );

  const refreshUnread = useCallback(() => {
    api.notifications().then((r) => setUnread(r.unread)).catch(() => {});
  }, []);

  useEffect(() => {
    if (!picked && branding.slug) setPicked(readPickedLocation(branding.slug));
  }, [branding.slug, picked]);

  const memberLocation = savedLocation ?? auth.client?.homeLocationId ?? null;
  const chooseLocation = useCallback(
    async (id: string) => {
      savePickedLocation(branding.slug, id);
      setPicked(id);
      if (!auth.client) return;
      setSavingLocation(true);
      try {
        await api.setLocation(id);
        setSavedLocation(id);
        setChangingLocation(false);
        refreshHome();
        setChanges((n) => n + 1);
      } catch (e) {
        feedback.error("Couldn't save your location", e instanceof Error ? e.message : "Please try again.");
      } finally {
        setSavingLocation(false);
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [branding.slug, auth.client, refreshHome],
  );

  // Signed in without a location on the account yet: use the one picked
  // before sign-in, if any.
  useEffect(() => {
    if (!multiLocation || !auth.client || auth.client.homeLocationId || savedLocation || !pickedValid || savingLocation) return;
    void chooseLocation(picked!);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [multiLocation, auth.client?.id, auth.client?.homeLocationId, pickedValid]);

  // Once per signed-in member (not on every refresh of their details). Home
  // brings the unread count itself; push setup and the other screens' code
  // wait until the page has settled.
  const clientId = auth.client?.id;
  useEffect(() => {
    setHome(null);
    setHomeError(null);
    if (!clientId) return;
    let alive = true;
    takeHome()
      .then((h) => alive && applyHome(h))
      .catch((e) => alive && failHome(e));
    const fromPush = openedFromPush();
    setStep(fromPush ? "notifications" : "home");
    if (fromPush) refreshUnread();
    whenIdle(() => {
      syncPushOnSignIn();
      for (const s of Object.values(screens)) if (s !== screens.intro && s !== screens.auth && s !== screens.newPassword) void s.load();
    });
    const onVisible = () => document.visibilityState === "visible" && refreshUnread();
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      alive = false;
      document.removeEventListener("visibilitychange", onVisible);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [clientId, refreshUnread]);

  // Coming back to Home from another tab shows fresh numbers.
  const lastStep = useRef<Step>("home");
  useEffect(() => {
    if (step === "home" && lastStep.current !== "home" && clientId) refreshHome();
    lastStep.current = step;
  }, [step, clientId, refreshHome]);

  // Every screen change starts at the top.
  useEffect(() => {
    document.querySelector("[data-scroll-root]")?.scrollTo(0, 0);
  }, [step]);

  if (branding.loading || !auth.ready) return <Splash />;

  // Password recovery (member followed the reset link) wins over everything
  // else — they must set a new password before continuing.
  if (auth.recovering) {
    return (
      <Shell>
        <NewPasswordScreen />
      </Shell>
    );
  }

  if (branding.error) {
    return (
      <Shell>
        <div className="min-h-full flex items-center justify-center px-8 text-center">
          <div>
            <div className="font-display text-[22px] text-[var(--bq-text-primary)] mb-2">Gym not found</div>
            <p className="text-[var(--bq-text-secondary)] text-sm">{branding.error}</p>
          </div>
        </div>
      </Shell>
    );
  }

  if (!auth.client) {
    return (
      <Shell>
        {!introDone && !auth.notice ? (
          <IntroScreen currentSlide={currentSlide} onSlideChange={setCurrentSlide} onComplete={() => setIntroDone(true)} />
        ) : multiLocation && !pickedValid && !auth.notice ? (
          <LocationScreen locations={locations} onPick={(id: string) => void chooseLocation(id)} />
        ) : (
          <AuthScreen />
        )}
      </Shell>
    );
  }

  // Each gym has its own app address. A member of another gym who signs in
  // here would see their own data under this gym's name — send them home.
  if (branding.data && auth.client.orgId !== branding.data.org.id) {
    return (
      <Shell>
        <div className="min-h-full flex items-center justify-center px-8 text-center">
          <div>
            <div className="font-display text-[22px] text-[var(--bq-text-primary)] mb-2">This isn't your gym's app</div>
            <p className="text-[var(--bq-text-secondary)] text-sm mb-6">Your membership is with another gym. Open the app link your gym gave you, or sign out to use a different account here.</p>
            <Button fullWidth onClick={() => void auth.signOut()}>
              Sign out
            </Button>
          </div>
        </div>
      </Shell>
    );
  }

  // A member of a multi-location gym needs a location before anything else:
  // the one picked before sign-in is being saved, or they choose one now.
  if (multiLocation && !memberLocation) {
    if (pickedValid && savingLocation) return <Splash />;
    return (
      <Shell>
        <LocationScreen locations={locations} current={null} busy={savingLocation} onPick={(id: string) => void chooseLocation(id)} />
      </Shell>
    );
  }

  // Changing location from Profile.
  if (changingLocation) {
    return (
      <Shell>
        <LocationScreen locations={locations} current={memberLocation} busy={savingLocation} onBack={() => setChangingLocation(false)} onPick={(id: string) => void chooseLocation(id)} />
      </Shell>
    );
  }

  if (homeError) {
    return (
      <Shell>
        <div className="min-h-full flex items-center justify-center px-8 text-center">
          <div className="w-full">
            <div className="font-display text-[22px] text-[var(--bq-text-primary)] mb-2">Couldn't load your home</div>
            <p className="text-[var(--bq-text-secondary)] text-sm mb-6">{homeError}</p>
            <Button fullWidth onClick={retryHome}>
              Try again
            </Button>
          </div>
        </div>
      </Shell>
    );
  }
  // Nothing of the app shows until Home's data is here.
  if (!home) return <Splash />;

  const go = (next: Step) => {
    setPreviousStep(step);
    setStep(next);
  };
  const back = () => setStep(previousStep && previousStep !== step ? previousStep : "home");
  const openNotifications = () => go("notifications");
  const bell = { onNotificationsClick: openNotifications, notificationCount: unread };

  const onScan = async (code: string) => {
    setScanning(false);
    try {
      const res = await api.checkIn(code.trim());
      const p = res.plan;
      if (res.deducted && p) {
        feedback.success("Checked in 💪", `1 session used · ${p.creditsRemaining} of ${p.creditsTotal} left on ${p.name}`);
      } else {
        feedback.success("Checked in 💪", "Checked in — enjoy your session!");
      }
      refreshUnread();
    } catch (e) {
      if (errorCode(e) === "no_sessions") {
        const plan = (e as ApiError).data?.plan as { name?: string } | null | undefined;
        feedback.error(
          "No sessions left",
          <>
            {plan?.name && <span className="block text-sm text-[var(--bq-text-tertiary)] mb-1">{plan.name} · 0 sessions remaining</span>}
            {e instanceof Error ? e.message : "No sessions left."}
          </>,
          { action: { label: "See plans", onClick: () => setQuick("plan") }, dismissLabel: "Got it" },
        );
      } else {
        feedback.error("Couldn't check you in", e instanceof Error ? e.message : "Check-in failed.");
      }
    }
  };

  const tab: NavItem = (NAV as string[]).includes(step) ? (step as NavItem) : step === "notifications" && previousStep && (NAV as string[]).includes(previousStep) ? (previousStep as NavItem) : "profile";

  return (
    <Shell>
      {step === "home" && (
        <HomeScreen
          data={home}
          onReload={refreshHome}
          userName={auth.client.name.split(" ")[0]}
          onWalletClick={() => go("wallet")}
          onPointsClick={() => go("rewards")}
          onPlanClick={() => go("membership")}
          onScheduleClick={() => go("schedule")}
          onBookingsClick={() => go("bookings")}
          onQuick={setQuick}
          onBookClass={setBooking}
          onCheckIn={() => setScanning(true)}
          {...bell}
        />
      )}

      {step === "schedule" && <ScheduleScreen {...bell} />}

      {step === "bookings" && <MyBookings key={changes} onBrowse={() => setQuick("book")} onRebook={rebook} />}

      {step === "prices" && <PricesScreen {...bell} />}

      {step === "wallet" && <WalletScreen {...bell} onBack={previousStep === "profile" || previousStep === "home" ? back : undefined} />}

      {step === "membership" && <MembershipScreen {...bell} />}

      {step === "rewards" && <RewardsScreen {...bell} onBack={previousStep === "profile" || previousStep === "home" ? back : undefined} />}

      {step === "notifications" && <NotificationsScreen onBack={back} onRead={() => setUnread(0)} />}

      {step === "profile" && (
        <ProfileScreen
          {...bell}
          onLogout={auth.signOut}
          onMembershipClick={() => go("membership")}
          onWalletClick={() => go("wallet")}
          onRewardsClick={() => go("rewards")}
          locationName={multiLocation ? (locations.find((l) => l.id === memberLocation)?.name ?? null) : null}
          onLocationClick={multiLocation ? () => setChangingLocation(true) : undefined}
        />
      )}

      <div
        className="fixed left-0 right-0 bottom-0 z-30 flex items-center justify-center gap-3 px-4"
        style={{ paddingBottom: "calc(12px + env(safe-area-inset-bottom))" }}
      >
        <BottomNav active={tab} onNavigate={(item: NavItem) => go(item)} />
        <Fab onClick={() => setScanning(true)} />
      </div>

      <QuickHost
        home={home}
        quick={quick}
        booking={booking}
        onQuick={setQuick}
        onBooking={setBooking}
        onReload={() => {
          refreshHome();
          setChanges((n) => n + 1);
        }}
        onSeeSchedule={() => go("schedule")}
        onSeeBookings={() => go("bookings")}
      />

      {scanning && <QRScannerScreen onClose={() => setScanning(false)} onScanSuccess={onScan} />}
    </Shell>
  );
}

export default App;
