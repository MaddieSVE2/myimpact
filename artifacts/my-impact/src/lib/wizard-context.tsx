import React, { createContext, useContext, useState, useEffect, useCallback, ReactNode } from 'react';
import { useAuth } from '@/lib/auth-context';
import type { ImpactInput, SelectedActivity, ImpactResult } from '@workspace/api-client-react';
import type { ActivityLocationValue } from '@/components/quicklog/LocationPicker';
import { type ReportPeriod, isReportPeriod, defaultReportPeriod, customPeriod, calendarPeriod } from '@/lib/report-period';

/**
 * sessionStorage key used by the Inspire page's "Log activity with this
 * charity" shortcut. The activities step reads it once on mount to pre-fill
 * describe mode with the chosen charity.
 */
export const CHARITY_SEED_KEY = "wizard:charity-seed";

export const INTEREST_OPTIONS = [
  { id: 'environment', label: 'The environment', emoji: '🌍', category: 'Environment' },
  { id: 'mental_health', label: 'Mental health', emoji: '🧠', category: 'Health' },
  { id: 'community', label: 'My community', emoji: '🤝', category: 'Community' },
  { id: 'education', label: 'Education', emoji: '📚', category: 'Education' },
  { id: 'physical_health', label: 'Physical health', emoji: '❤️', category: 'Health' },
  { id: 'fairness', label: 'Fairness & equality', emoji: '⚖️', category: 'Community' },
  { id: 'animal_welfare', label: 'Animal welfare', emoji: '🐾', category: 'Environment' },
  { id: 'children', label: 'Children & young people', emoji: '👦', category: 'Education' },
  { id: 'older_people', label: 'Older people', emoji: '👴', category: 'Community' },
  { id: 'poverty', label: 'Poverty & hunger', emoji: '🍽️', category: 'Community' },
  { id: 'arts', label: 'Arts & culture', emoji: '🎨', category: 'Community' },
  { id: 'sport', label: 'Sport & fitness', emoji: '🏃', category: 'Health' },
  { id: 'homelessness', label: 'Housing & homelessness', emoji: '🏠', category: 'Community' },
  { id: 'digital', label: 'Digital skills', emoji: '💻', category: 'Education' },
  { id: 'disability', label: 'Disability & accessibility', emoji: '♿', category: 'Community' },
  { id: 'international', label: 'International development', emoji: '🌐', category: 'Community' },
  { id: 'caring', label: 'Caring for family', emoji: '🤲', category: 'Health' },
  { id: 'military', label: 'Military / Forces service', emoji: '🎖️', category: 'Community' },
];

export const CUSTOM_INTEREST_CATEGORIES = ['Environment', 'Health', 'Education', 'Community'] as const;
export type CustomInterestCategory = typeof CUSTOM_INTEREST_CATEGORIES[number];
export type CustomInterestCategoryMap = Record<string, CustomInterestCategory | null>;

export interface CustomActivityDetail {
  activityId: string;
  name: string;
  quantity: number;
  hoursPerYear: number;
  valuePerUnit: number;
  unit: string;
  proxy: string;
  proxyYear: string;
  sdg: string;
  sdgColor: string;
  /** Other people who took part (lib/attribution.ts). Absent or 0 = alone. */
  othersCount?: number;
}

export interface LocationMeta {
  region: string;
  outwardCode: string;
  lat: number;
  lng: number;
  adminDistrict: string;
  // Set when the location box resolved this; records and older drafts don't
  // carry them.
  postcode?: string;
  locationName?: string | null;
  country?: string;
}

export interface ActivitySelectionDraft {
  selectedIds: string[];
  quantities: Record<string, number>;
  hours: Record<string, number>;
  /** Other people who took part, by activity id (lib/attribution.ts). Older drafts have none. */
  others?: Record<string, number>;
  phase: 'select' | 'quantify';
  quantifyIndex: number;
}

export type ActivityMode = 'pick' | 'describe';

interface WizardState {
  location: string;
  locationMeta: LocationMeta | null;
  interests: string[];
  customInterests: string[];
  customInterestCategories: CustomInterestCategoryMap;
  careerBreak: boolean;
  situations: string[];
  input: ImpactInput;
  customActivities: CustomActivityDetail[];
  result: ImpactResult | null;
  activitySelection: ActivitySelectionDraft;
  activityMode: ActivityMode;
  // ISO YYYY-MM-DD date the in-progress record will count toward.
  // Defaults to today; the user can backdate it from the Contributions step
  // when logging a past activity. Drives the calendar-year bucketing.
  entryDate: string;
  // ONE authoritative reporting period for the Full Impact Report, chosen or
  // confirmed at the start of the journey. Defaults to the current calendar
  // year; the user is never asked again mid-flow or at save time. Ignored by
  // Quick Log (which keeps its per-occurrence date) and by edits of existing
  // records (which preserve their original period).
  reportPeriod: ReportPeriod;
  // When set, the wizard is editing an existing saved record in place rather
  // than creating a new one. On save, Results passes this as `targetRecordId`
  // so the server updates the same row (re-running the social-value engine)
  // instead of inserting a duplicate. `editPeriod` preserves the record's
  // original period label so an edit doesn't silently relabel it.
  editRecordId: string | null;
  editPeriod: string | null;
  // Optional loose activity location (town / postcode area / online /
  // multiple) attached to the impact record. Never mandatory and never
  // inferred from the user's home postcode.
  activityLocation: ActivityLocationValue | null;
}

export interface HistoryRecord {
  impactResult: ImpactResult;
  activities: SelectedActivity[];
  situation?: string | null;
  region?: string | null;
  outwardCode?: string | null;
  lat?: number | null;
  lng?: number | null;
  // Optional entry date (ISO YYYY-MM-DD). When provided, the wizard
  // will pre-fill its date picker with this value so an "edit" flow
  // can keep the entry on its original calendar day unless the user
  // deliberately changes it.
  entryDate?: string | null;
  // Optional structured activity location stored on the record. Loaders
  // MUST set the wizard's activityLocation from this (null clears any
  // stale location left over from a previous wizard session) so an edit
  // never silently erases or swaps the record's location.
  location?: ActivityLocationValue | null;
  // Optional contribution inputs the entry was originally saved with.
  // These aren't stored as raw columns, but both are recoverable from
  // the saved result: donationsGBP === impactResult.donationsValue, and
  // additionalVolunteerHours === totalHours minus the summed activity
  // hours. When provided, the edit flow pre-fills the Contributions step
  // so they aren't reset to 0 on save.
  donationsGBP?: number | null;
  additionalVolunteerHours?: number | null;
  // Optional authoritative report period stored on the record (Full Impact
  // Report saves). When present, the edit flow MUST restore it into the
  // wizard's reportPeriod so year-derived UI (e.g. the Results annual hero)
  // matches the calendar year the server buckets the record into — the
  // server preserves the stored period on edits and clamps the entry date
  // against it.
  reportStartDate?: string | null;
  reportEndDate?: string | null;
  reportPeriodType?: string | null;
}

interface WizardContextType extends WizardState {
  setLocation: (location: string) => void;
  setLocationMeta: (meta: LocationMeta | null) => void;
  addCustomInterest: (val: string) => boolean;
  updateCustomInterest: (current: string, next: string) => boolean;
  removeCustomInterest: (val: string) => void;
  setCustomInterestCategory: (interest: string, category: CustomInterestCategory | null) => void;
  toggleInterest: (interestId: string) => void;
  setCareerBreak: (val: boolean) => void;
  toggleSituation: (id: string) => void;
  seedFromProfile: (profile: { postcode: string | null; locationName?: string | null; interests: string[]; customInterests?: string[]; customInterestCategories?: CustomInterestCategoryMap; situations: string[] }) => void;
  updateInput: (updates: Partial<ImpactInput>) => void;
  addActivity: (activity: SelectedActivity) => void;
  removeActivity: (index: number) => void;
  addCustomActivity: (detail: CustomActivityDetail) => void;
  removeCustomActivity: (activityId: string) => void;
  setResult: (result: ImpactResult) => void;
  loadFromRecord: (record: HistoryRecord) => void;
  loadRecordForEdit: (record: HistoryRecord, recordId: string, period?: string | null) => void;
  setEditRecordId: (id: string | null) => void;
  setActivityLocation: (loc: ActivityLocationValue | null) => void;
  loadFromTemplate: (activities: SelectedActivity[], donationsGBP: number) => void;
  reset: () => void;
  clearDraft: () => void;
  hasDraft: boolean;
  setActivitySelection: (sel: Partial<ActivitySelectionDraft>) => void;
  setActivityMode: (mode: ActivityMode) => void;
  setEntryDate: (iso: string) => void;
  setReportPeriod: (period: ReportPeriod) => void;
}

const defaultInput: ImpactInput = {
  description: '',
  activities: [],
  donationsGBP: 0,
  additionalVolunteerHours: 0,
};

const defaultActivitySelection: ActivitySelectionDraft = {
  selectedIds: [],
  quantities: {},
  hours: {},
  phase: 'select',
  quantifyIndex: 0,
};

function todayIso(): string {
  return new Date().toISOString().slice(0, 10);
}

// Rebuild the wizard's separate customActivities array from a saved record's
// stored result. Custom ("describe your own") activities are persisted inside
// the result's activityBreakdowns under category "Custom"; the stored jsonb
// keeps the extra fields (quantity, valuePerUnit, unit) that the typed
// ImpactResult breakdown doesn't declare, so we read them through a cast.
function restoreCustomActivities(result: ImpactResult | null | undefined): CustomActivityDetail[] {
  const breakdowns = (result?.activityBreakdowns ?? []) as unknown as Array<Record<string, unknown>>;
  return breakdowns
    .filter(b => b.category === 'Custom')
    .map(b => {
      const impactValue = Number(b.impactValue ?? 0);
      let quantity = Number(b.quantity ?? 0);
      let valuePerUnit = Number(b.valuePerUnit ?? 0);
      let unit = typeof b.unit === 'string' && b.unit ? b.unit : '';
      // Older records were saved before the engine persisted the raw pricing
      // inputs (quantity/valuePerUnit/unit) in the breakdown. For those,
      // reconstruct a pricing that re-values to exactly the stored
      // impactValue (1 item × impactValue), so an edit round-trip never
      // silently drops or changes the custom activity's value.
      if (!unit || valuePerUnit <= 0) {
        quantity = 1;
        valuePerUnit = impactValue;
        unit = 'item';
      }
      return {
        activityId: String(b.activityId ?? `custom_${Date.now()}`),
        name: String(b.activityName ?? 'Custom activity'),
        quantity,
        hoursPerYear: Number(b.hours ?? 0),
        valuePerUnit,
        unit,
        proxy: String(b.proxy ?? ''),
        proxyYear: String(b.proxyYear ?? ''),
        sdg: String(b.sdg ?? ''),
        sdgColor: String(b.sdgColor ?? ''),
        // Carried as stored: the screens and the server read it with lib/attribution.ts,
        // which this file does not import so that it stays out of the first bundle.
        othersCount: b.othersCount as number | undefined,
      };
    });
}

const defaultState: WizardState = {
  location: '',
  locationMeta: null,
  interests: [],
  customInterests: [],
  customInterestCategories: {},
  careerBreak: false,
  situations: [],
  input: defaultInput,
  customActivities: [],
  result: null,
  activitySelection: defaultActivitySelection,
  activityMode: 'pick',
  entryDate: todayIso(),
  reportPeriod: defaultReportPeriod(),
  editRecordId: null,
  editPeriod: null,
  activityLocation: null,
};

export const WIZARD_DRAFT_KEY = 'wizard_draft_v1';
const DRAFT_KEY = WIZARD_DRAFT_KEY;

type StoredDraft = Partial<WizardState> & { interests?: string[]; situation?: string | null; userId?: string | null };

export function normalizeCustomInterest(value: string): string {
  return value.trim().replace(/\s+/g, ' ');
}

export function hasCustomInterest(values: string[], candidate: string, except?: string): boolean {
  const key = normalizeCustomInterest(candidate).toLocaleLowerCase('en-GB');
  const exceptKey = except ? normalizeCustomInterest(except).toLocaleLowerCase('en-GB') : null;
  return values.some(value => {
    const valueKey = normalizeCustomInterest(value).toLocaleLowerCase('en-GB');
    return valueKey !== exceptKey && valueKey === key;
  });
}

const CUSTOM_INTEREST_CATEGORY_KEYWORDS: Record<string, string[]> = {
  Environment: ['environment', 'climate', 'nature', 'wildlife', 'animal', 'sustainability', 'conservation'],
  Health: ['health', 'wellbeing', 'mental', 'care', 'caring', 'disability', 'medical'],
  Education: ['education', 'learning', 'school', 'skills', 'literacy', 'children', 'young people', 'youth'],
  Community: ['community', 'refugee', 'housing', 'homeless', 'poverty', 'justice', 'equality', 'prison', 'violence', 'veteran'],
};

export function inferCustomInterestCategory(value: string): CustomInterestCategory | null {
  const normalized = normalizeCustomInterest(value).toLocaleLowerCase('en-GB');
  for (const category of CUSTOM_INTEREST_CATEGORIES) {
    if (CUSTOM_INTEREST_CATEGORY_KEYWORDS[category].some(keyword => normalized.includes(keyword))) {
      return category;
    }
  }
  return null;
}

export function buildCustomInterestCategoryMap(
  values: string[],
  stored?: CustomInterestCategoryMap,
): CustomInterestCategoryMap {
  return Object.fromEntries(values.map(value => {
    const hasStoredValue = stored && Object.prototype.hasOwnProperty.call(stored, value);
    const storedValue = hasStoredValue ? stored[value] : undefined;
    const category = storedValue === null || CUSTOM_INTEREST_CATEGORIES.includes(storedValue as CustomInterestCategory)
      ? storedValue
      : inferCustomInterestCategory(value);
    return [value, category ?? null];
  }));
}

export function inferCustomInterestCategories(
  values: string[],
  categoryMap?: CustomInterestCategoryMap,
): Set<string> {
  const categories = new Set<string>();
  const resolved = buildCustomInterestCategoryMap(values, categoryMap);
  for (const value of values) {
    const category = resolved[value];
    if (category) categories.add(category);
  }
  return categories;
}

function loadDraft(): StoredDraft | null {
  try {
    const raw = localStorage.getItem(DRAFT_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null) return null;
    return parsed as StoredDraft;
  } catch {
    return null;
  }
}

function saveDraft(state: WizardState, userId?: string | null) {
  try {
    localStorage.setItem(DRAFT_KEY, JSON.stringify({ ...state, userId: userId ?? null }));
  } catch {
    // ignore storage errors
  }
}

function removeDraft() {
  try {
    localStorage.removeItem(DRAFT_KEY);
  } catch {
    // ignore
  }
}

const WizardContext = createContext<WizardContextType | undefined>(undefined);

function getInitialState(): { state: WizardState; hasDraft: boolean } {
  const draft = loadDraft();
  if (draft) {
    const legacyInterests: string[] = draft.interests ?? [];
    const hadLegacyCareerBreak = legacyInterests.includes('career_break');
    const sanitizedInterests = legacyInterests.filter(id =>
      INTEREST_OPTIONS.some(o => o.id === id)
    );
    // Migrate legacy `situation: string | null` to `situations: string[]`
    const situations: string[] = Array.isArray(draft.situations)
      ? draft.situations
      : (draft.situation ? [draft.situation] : []);
    return {
      state: {
        location: draft.location ?? '',
        locationMeta: draft.locationMeta ?? null,
        interests: sanitizedInterests,
        customInterests: Array.isArray(draft.customInterests)
          ? draft.customInterests.map(normalizeCustomInterest).filter(Boolean)
          : (typeof (draft as StoredDraft & { customInterest?: unknown }).customInterest === 'string'
              ? [normalizeCustomInterest((draft as StoredDraft & { customInterest: string }).customInterest)].filter(Boolean)
              : []),
        customInterestCategories:
          draft.customInterestCategories && typeof draft.customInterestCategories === 'object'
            ? draft.customInterestCategories
            : {},
        careerBreak: draft.careerBreak ?? hadLegacyCareerBreak,
        situations,
        // A draft from an older version may lack a field the server insists on.
        input: { ...defaultInput, ...(draft.input ?? {}) },
        customActivities: draft.customActivities ?? [],
        result: null,
        activitySelection: draft.activitySelection ?? defaultActivitySelection,
        activityMode: (draft.activityMode as ActivityMode | undefined) ?? 'pick',
        entryDate: typeof draft.entryDate === 'string' && draft.entryDate ? draft.entryDate : todayIso(),
        reportPeriod: isReportPeriod(draft.reportPeriod) ? draft.reportPeriod : defaultReportPeriod(),
        editRecordId: typeof draft.editRecordId === 'string' ? draft.editRecordId : null,
        editPeriod: typeof draft.editPeriod === 'string' ? draft.editPeriod : null,
        activityLocation: (draft.activityLocation && typeof draft.activityLocation === 'object') ? draft.activityLocation : null,
      },
      hasDraft: true,
    };
  }
  return { state: defaultState, hasDraft: false };
}

export function WizardProvider({ children }: { children: ReactNode }) {
  const { user, isLoading: authLoading } = useAuth();
  const [{ state: initialState, hasDraft: initialHasDraft }] = useState(getInitialState);

  const [hasDraft, setHasDraft] = useState(initialHasDraft);
  const [location, setLocationState] = useState(initialState.location);
  const [locationMeta, setLocationMetaState] = useState<LocationMeta | null>(initialState.locationMeta);
  const [interests, setInterests] = useState<string[]>(initialState.interests);
  const [customInterests, setCustomInterestsState] = useState<string[]>(initialState.customInterests);
  const [customInterestCategories, setCustomInterestCategories] = useState<CustomInterestCategoryMap>(() =>
    buildCustomInterestCategoryMap(initialState.customInterests, initialState.customInterestCategories)
  );
  const [careerBreak, setCareerBreakState] = useState<boolean>(initialState.careerBreak);
  const [situations, setSituationsState] = useState<string[]>(initialState.situations);
  const [input, setInput] = useState<ImpactInput>(initialState.input);
  const [customActivities, setCustomActivities] = useState<CustomActivityDetail[]>(initialState.customActivities);
  const [result, setResultState] = useState<ImpactResult | null>(null);
  const [activitySelection, setActivitySelectionState] = useState<ActivitySelectionDraft>(initialState.activitySelection);
  const [activityMode, setActivityModeState] = useState<ActivityMode>(initialState.activityMode);
  const [entryDate, setEntryDateState] = useState<string>(initialState.entryDate);
  const setEntryDate = useCallback((iso: string) => setEntryDateState(iso || todayIso()), []);
  const [reportPeriod, setReportPeriodState] = useState<ReportPeriod>(initialState.reportPeriod);
  const setReportPeriod = useCallback((p: ReportPeriod) => setReportPeriodState(p), []);
  const [editRecordId, setEditRecordIdState] = useState<string | null>(initialState.editRecordId);
  const [editPeriod, setEditPeriodState] = useState<string | null>(initialState.editPeriod);
  const [activityLocation, setActivityLocationState] = useState<ActivityLocationValue | null>(initialState.activityLocation);
  const setActivityLocation = useCallback((loc: ActivityLocationValue | null) => setActivityLocationState(loc), []);
  const setEditRecordId = useCallback((id: string | null) => {
    setEditRecordIdState(id);
    if (id === null) setEditPeriodState(null);
  }, []);

  const setActivitySelection = useCallback((sel: Partial<ActivitySelectionDraft>) => {
    setActivitySelectionState(prev => ({ ...prev, ...sel }));
  }, []);

  useEffect(() => {
    if (result !== null) return;
    const hasProgress = !!(location || interests.length > 0 || customInterests.length > 0 || careerBreak || situations.length > 0 ||
      input.activities.length > 0 || input.donationsGBP > 0 ||
      input.additionalVolunteerHours > 0 || customActivities.length > 0 ||
      activitySelection.selectedIds.length > 0);
    if (hasProgress) {
      saveDraft({ location, locationMeta, interests, customInterests, customInterestCategories, careerBreak, situations, input, customActivities, result, activitySelection, activityMode, entryDate, reportPeriod, editRecordId, editPeriod, activityLocation }, user?.id);
    } else {
      removeDraft();
      setHasDraft(false);
    }
  }, [location, locationMeta, interests, customInterests, customInterestCategories, careerBreak, situations, input, customActivities, result, activitySelection, activityMode, entryDate, reportPeriod, editRecordId, editPeriod, activityLocation, user?.id]);

  const setLocation = (loc: string) => setLocationState(loc);
  const setLocationMeta = (meta: LocationMeta | null) => setLocationMetaState(meta);
  const addCustomInterest = useCallback((value: string) => {
    const normalized = normalizeCustomInterest(value);
    if (!normalized || normalized.length > 100 || hasCustomInterest(customInterests, normalized)) return false;
    setCustomInterestsState(prev => [...prev, normalized]);
    setCustomInterestCategories(prev => ({ ...prev, [normalized]: inferCustomInterestCategory(normalized) }));
    return true;
  }, [customInterests]);
  const updateCustomInterest = useCallback((current: string, value: string) => {
    const normalized = normalizeCustomInterest(value);
    if (!normalized || normalized.length > 100 || hasCustomInterest(customInterests, normalized, current)) return false;
    setCustomInterestsState(prev => prev.map(item => item === current ? normalized : item));
    setCustomInterestCategories(prev => {
      const { [current]: previousCategory, ...rest } = prev;
      return {
        ...rest,
        [normalized]: previousCategory !== undefined
          ? previousCategory
          : inferCustomInterestCategory(normalized),
      };
    });
    return true;
  }, [customInterests]);
  const removeCustomInterest = useCallback((value: string) => {
    setCustomInterestsState(prev => prev.filter(item => item !== value));
    setCustomInterestCategories(prev => {
      const { [value]: _removed, ...rest } = prev;
      return rest;
    });
  }, []);
  const setCustomInterestCategory = useCallback((interest: string, category: CustomInterestCategory | null) => {
    setCustomInterestCategories(prev => ({ ...prev, [interest]: category }));
  }, []);
  const setCareerBreak = (val: boolean) => setCareerBreakState(val);

  const toggleSituation = (id: string) => {
    setSituationsState(prev => {
      const next = prev.includes(id) ? prev.filter(s => s !== id) : [...prev, id];
      // Keep careerBreak in sync for legacy/guest compatibility
      setCareerBreakState(next.includes('career_break'));
      return next;
    });
  };

  const seedFromProfile = useCallback((profile: { postcode: string | null; locationName?: string | null; interests: string[]; customInterests?: string[]; customInterestCategories?: CustomInterestCategoryMap; situations: string[] }) => {
    setLocationState(profile.locationName || profile.postcode || '');
    const sanitized = (profile.interests ?? []).filter(id => INTEREST_OPTIONS.some(o => o.id === id));
    setInterests(sanitized);
    const custom = (profile.customInterests ?? []).map(normalizeCustomInterest).filter(Boolean);
    setCustomInterestsState(custom);
    setCustomInterestCategories(buildCustomInterestCategoryMap(custom, profile.customInterestCategories));
    setSituationsState(profile.situations ?? []);
    setCareerBreakState((profile.situations ?? []).includes('career_break'));
  }, []);

  const toggleInterest = (interestId: string) => {
    setInterests(prev =>
      prev.includes(interestId) ? prev.filter(i => i !== interestId) : [...prev, interestId]
    );
  };

  const updateInput = (updates: Partial<ImpactInput>) => {
    setInput(prev => ({ ...prev, ...updates }));
  };

  const addActivity = (activity: SelectedActivity) => {
    setInput(prev => ({ ...prev, activities: [...prev.activities, activity] }));
  };

  const removeActivity = (index: number) => {
    setInput(prev => ({ ...prev, activities: prev.activities.filter((_, i) => i !== index) }));
  };

  const addCustomActivity = (detail: CustomActivityDetail) => {
    setCustomActivities(prev => [...prev, detail]);
  };

  const removeCustomActivity = (activityId: string) => {
    setCustomActivities(prev => prev.filter(a => a.activityId !== activityId));
  };

  const setActivityMode = (mode: ActivityMode) => setActivityModeState(mode);

  const setResult = (r: ImpactResult) => {
    setResultState(r);
    setActivitySelectionState(defaultActivitySelection);
    setActivityModeState('pick');
    removeDraft();
    setHasDraft(false);
  };

  const loadFromRecord = useCallback((record: HistoryRecord) => {
    setResultState(record.impactResult);
    setInput({
      description: '',
      activities: record.activities,
      donationsGBP: 0,
      additionalVolunteerHours: 0,
    });
    // This record's own "describe your own" activities, never another session's.
    setCustomActivities(restoreCustomActivities(record.impactResult));
    const recs = record.situation ? [record.situation] : [];
    setSituationsState(recs);
    setCareerBreakState(record.situation === 'career_break');
    setInterests([]);
    setCustomInterestsState([]);
    setCustomInterestCategories({});
    if (record.region != null && record.lat != null && record.lng != null && record.outwardCode != null) {
      setLocationState(record.outwardCode);
      setLocationMetaState({
        region: record.region,
        outwardCode: record.outwardCode,
        lat: record.lat,
        lng: record.lng,
        adminDistrict: record.region ?? '',
      });
    } else {
      setLocationState('');
      setLocationMetaState(null);
    }
    setActivitySelectionState(defaultActivitySelection);
    // Restore (or clear) the record's structured activity location so a
    // later save can't inherit a location from an unrelated wizard session.
    setActivityLocationState(record.location ?? null);
    // Pre-fill the wizard's date picker with the record's existing
    // entryDate so an "edit" flow keeps the entry on its original day
    // unless the user deliberately changes it. Falls back to today
    // when the record didn't carry one (e.g. older history items used
    // for re-running the calculator).
    setEntryDateState(record.entryDate || todayIso());
    removeDraft();
    setHasDraft(false);
  }, []);

  const loadRecordForEdit = useCallback((record: HistoryRecord, recordId: string, period?: string | null) => {
    // Editing an existing entry in place: load its activities and mirror them
    // into the activity-selection draft (so the activities step shows them as
    // already chosen), preserve the entry's date and location, and remember the
    // record id so the eventual save targets the same row instead of inserting
    // a duplicate. result is cleared so the user re-runs the calculator and the
    // server recomputes the social value from the edited activities.
    setResultState(null);
    setInput({
      description: '',
      activities: record.activities,
      // Restore the original donation amount and extra volunteer hours so an
      // edit doesn't silently zero them out. Both are optional on the record
      // (older callers omit them); fall back to 0 and clamp negatives in case
      // a derived value underflows.
      donationsGBP: Math.max(0, record.donationsGBP ?? 0),
      additionalVolunteerHours: Math.max(0, record.additionalVolunteerHours ?? 0),
    });
    // Restore any "describe your own" activities saved on this record so they
    // are re-valued (and re-shown) on edit rather than silently dropped. They
    // live in the stored result's breakdowns under category "Custom"; the
    // jsonb preserves the extra fields (quantity, valuePerUnit, unit) the
    // typed ImpactResult doesn't declare, so we read them via a cast. Predefined
    // activities come from record.activities, so there's no double-counting.
    setCustomActivities(restoreCustomActivities(record.impactResult));
    const recs = record.situation ? [record.situation] : [];
    setSituationsState(recs);
    setCareerBreakState(record.situation === 'career_break');
    setInterests([]);
    setCustomInterestsState([]);
    setCustomInterestCategories({});
    if (record.region != null && record.lat != null && record.lng != null && record.outwardCode != null) {
      setLocationState(record.outwardCode);
      setLocationMetaState({
        region: record.region,
        outwardCode: record.outwardCode,
        lat: record.lat,
        lng: record.lng,
        adminDistrict: '',
      });
    } else {
      setLocationState('');
      setLocationMetaState(null);
    }
    const selectedIds = record.activities.map(a => a.activityId);
    const quantities: Record<string, number> = {};
    const hours: Record<string, number> = {};
    const others: Record<string, number> = {};
    for (const a of record.activities) {
      quantities[a.activityId] = a.quantity;
      hours[a.activityId] = a.hoursPerYear;
      const withOthers = (a as { othersCount?: number }).othersCount;
      if (withOthers) others[a.activityId] = withOthers;
    }
    setActivitySelectionState({
      selectedIds,
      quantities,
      hours,
      others,
      phase: 'select',
      quantifyIndex: 0,
    });
    setActivityModeState('pick');
    setEntryDateState(record.entryDate || todayIso());
    // Restore the record's authoritative report period so year-derived UI
    // (Results' annual hero) queries the same calendar year the server will
    // keep the record in. Records without a stored period are bucketed purely
    // by their entry date, so mirror that with a calendar period around it —
    // never leave a stale/default period from a previous wizard session.
    const isIsoDate = (s: unknown): s is string => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s);
    if (isIsoDate(record.reportStartDate) && isIsoDate(record.reportEndDate)) {
      const restored = customPeriod(record.reportStartDate, record.reportEndDate);
      const rt = record.reportPeriodType;
      setReportPeriodState(
        rt === 'calendar' || rt === 'academic' ? { ...restored, type: rt } : restored,
      );
    } else {
      const entryYear = isIsoDate(record.entryDate) ? parseInt(record.entryDate.slice(0, 4), 10) : NaN;
      setReportPeriodState(
        Number.isFinite(entryYear) && entryYear > 2000
          ? calendarPeriod(entryYear)
          : defaultReportPeriod(),
      );
    }
    // Preserve the record's own structured location — explicitly set null
    // when it has none, otherwise a stale location from a previously viewed
    // or created record would be written (and disclosed to the member's
    // org via webhooks) on save.
    setActivityLocationState(record.location ?? null);
    setEditRecordIdState(recordId);
    setEditPeriodState(period ?? null);
  }, []);

  const loadFromTemplate = useCallback((activities: SelectedActivity[], donationsGBP: number) => {
    setResultState(null);
    setInput({
      description: '',
      activities,
      donationsGBP,
      additionalVolunteerHours: 0,
    });
    // Mirror activities into selection draft so the activities step shows them
    // as selected if the user navigates back to it.
    const selectedIds = activities.map(a => a.activityId);
    const quantities: Record<string, number> = {};
    const hours: Record<string, number> = {};
    const others: Record<string, number> = {};
    for (const a of activities) {
      quantities[a.activityId] = a.quantity;
      hours[a.activityId] = a.hoursPerYear;
      const withOthers = (a as { othersCount?: number }).othersCount;
      if (withOthers) others[a.activityId] = withOthers;
    }
    setActivitySelectionState({
      selectedIds,
      quantities,
      hours,
      others,
      phase: 'select',
      quantifyIndex: 0,
    });
    removeDraft();
    setHasDraft(false);
  }, []);

  const reset = () => {
    setLocationState('');
    setLocationMetaState(null);
    setInterests([]);
    setCustomInterestsState([]);
    setCareerBreakState(false);
    setSituationsState([]);
    setInput(defaultInput);
    setCustomActivities([]);
    setResultState(null);
    setActivitySelectionState(defaultActivitySelection);
    setActivityModeState('pick');
    setEntryDateState(todayIso());
    setReportPeriodState(defaultReportPeriod());
    setEditRecordIdState(null);
    setEditPeriodState(null);
    setActivityLocationState(null);
    removeDraft();
    setHasDraft(false);
  };

  const clearDraft = useCallback(() => {
    setLocationState('');
    setLocationMetaState(null);
    setInterests([]);
    setCustomInterestsState([]);
    setCareerBreakState(false);
    setSituationsState([]);
    setInput(defaultInput);
    setCustomActivities([]);
    setResultState(null);
    setActivitySelectionState(defaultActivitySelection);
    setActivityModeState('pick');
    setEntryDateState(todayIso());
    setReportPeriodState(defaultReportPeriod());
    setEditRecordIdState(null);
    setEditPeriodState(null);
    // Clear the structured activity location too — clearDraft runs when a
    // different user's draft is discarded on auth change, and a leftover
    // location must never leak into (or be saved on) another account.
    setActivityLocationState(null);
    removeDraft();
    setHasDraft(false);
  }, []);

  // When auth resolves, discard any draft that was saved by a different user.
  // This prevents user A's localStorage draft from leaking into user B's session.
  const userId = user?.id ?? null;
  useEffect(() => {
    if (authLoading) return;
    if (!userId) return; // guest — keep any existing draft
    const draft = loadDraft();
    if (!draft) return;
    const storedUserId = (draft as StoredDraft).userId;
    if (storedUserId && storedUserId !== userId) {
      clearDraft();
    }
  }, [authLoading, userId, clearDraft]);

  return (
    <WizardContext.Provider value={{
      location, locationMeta, interests, customInterests, customInterestCategories, careerBreak, situations, input, customActivities, result, activitySelection, activityMode, entryDate, reportPeriod, editRecordId, editPeriod, activityLocation,
      setLocation, setLocationMeta, addCustomInterest, updateCustomInterest, removeCustomInterest, setCustomInterestCategory, toggleInterest, setCareerBreak, toggleSituation, seedFromProfile, updateInput,
      addActivity, removeActivity, addCustomActivity, removeCustomActivity, setResult, loadFromRecord, loadRecordForEdit, setEditRecordId, loadFromTemplate, reset,
      clearDraft, hasDraft, setActivitySelection, setActivityMode, setEntryDate, setReportPeriod, setActivityLocation,
    }}>
      {children}
    </WizardContext.Provider>
  );
}

export function useWizard() {
  const context = useContext(WizardContext);
  if (context === undefined) throw new Error('useWizard must be used within a WizardProvider');
  return context;
}
