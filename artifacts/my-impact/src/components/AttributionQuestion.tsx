import { useEffect, useState } from "react";
import { NumberInput } from "@/components/ui/number-input";
import { MAX_OTHERS, othersCountOf, shareLabel } from "@/lib/attribution";

/**
 * "Did you do this alone or with others?" for one activity. The answer is
 * the number of OTHER people (0 = alone): the activity's value is then shared
 * equally between everyone who took part (lib/attribution.ts). Hours are the
 * member's own and are not shared.
 *
 * "With others" with the number left empty counts as alone until a number is
 * entered. Give the component a new `key` to reset it along with its form.
 */
export function AttributionQuestion({
  id,
  value,
  onChange,
  ongoing = false,
  legend = ongoing ? "Do you do this alone or with others?" : "Did you do this alone or with others?",
  compact = false,
  disabled = false,
}: {
  /** Unique within the page: prefixes the input ids and test ids. */
  id: string;
  /** Other people who took part. 0 = alone. */
  value: number;
  onChange: (othersCount: number) => void;
  /** For something done regularly (a yearly estimate): asks in the present tense. */
  ongoing?: boolean;
  legend?: string;
  compact?: boolean;
  disabled?: boolean;
}) {
  const others = othersCountOf({ othersCount: value });
  const [withOthers, setWithOthers] = useState(others > 0);

  // An answer filled in from outside (a saved entry, a remembered answer).
  useEffect(() => {
    if (others > 0) setWithOthers(true);
  }, [others]);

  const choose = (together: boolean) => {
    setWithOthers(together);
    onChange(together ? Math.max(1, others) : 0);
  };

  const optionClass = (selected: boolean) =>
    `inline-flex items-center justify-center rounded-md border font-medium transition-colors cursor-pointer ${
      compact ? "px-2.5 py-1.5 text-xs" : "px-3.5 py-2 min-h-[40px] text-sm"
    } ${
      selected
        ? "border-primary bg-primary/10 text-foreground"
        : "border-border bg-white text-muted-foreground hover:border-foreground/40"
    } ${disabled ? "opacity-60 cursor-not-allowed" : ""} focus-within:ring-2 focus-within:ring-primary/40`;

  return (
    <fieldset className="min-w-0" data-testid={`${id}-attribution`} disabled={disabled}>
      <legend className={compact ? "text-[11px] font-medium text-foreground mb-1" : "block text-sm font-medium text-foreground mb-2"}>
        {legend}
      </legend>
      <div className="flex flex-wrap gap-2">
        <label className={optionClass(!withOthers)}>
          <input
            type="radio"
            name={`${id}-attribution`}
            className="sr-only"
            checked={!withOthers}
            onChange={() => choose(false)}
            data-testid={`${id}-attribution-alone`}
          />
          Just me
        </label>
        <label className={optionClass(withOthers)}>
          <input
            type="radio"
            name={`${id}-attribution`}
            className="sr-only"
            checked={withOthers}
            onChange={() => choose(true)}
            data-testid={`${id}-attribution-others`}
          />
          With others
        </label>
      </div>

      {withOthers && (
        <div className="mt-3">
          <label htmlFor={`${id}-attribution-count`} className={compact ? "block text-[11px] font-medium text-foreground mb-1" : "block text-sm font-medium text-foreground mb-2"}>
            {ongoing ? "How many other people take part?" : "How many other people took part?"}
          </label>
          <div className="flex items-center gap-3">
            <NumberInput
              id={`${id}-attribution-count`}
              min="1"
              max={String(MAX_OTHERS)}
              step="1"
              inputMode="numeric"
              value={others || ""}
              onChange={(e) => onChange(othersCountOf({ othersCount: e.target.value }))}
              className={
                compact
                  ? "w-24 px-3 py-2 text-sm bg-white border border-border rounded-md focus:outline-none focus:ring-1 focus:ring-foreground/20"
                  : "w-28 p-2.5 rounded-md bg-white border border-border text-base font-semibold text-center focus:border-primary outline-none"
              }
              aria-describedby={`${id}-attribution-help`}
              data-testid={`${id}-attribution-count`}
            />
            <span className={compact ? "text-xs text-muted-foreground" : "text-sm text-muted-foreground"}>
              {others === 1 ? "other person" : "other people"}, not counting you
            </span>
          </div>
          <p id={`${id}-attribution-help`} className={`text-muted-foreground mt-2 ${compact ? "text-[11px]" : "text-xs"}`}>
            {others > 0
              ? `The activity's value is shared equally between everyone who ${ongoing ? "takes" : "took"} part, so ${shareLabel(others)} of it counts for you. Your hours still count in full.`
              : `Enter a number so the activity's value can be shared equally between everyone who ${ongoing ? "takes" : "took"} part.`}
          </p>
        </div>
      )}
    </fieldset>
  );
}
