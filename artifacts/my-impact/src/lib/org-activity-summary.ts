import type { SkillBreakdownPoint } from "@/lib/skills";
import type { SdgBreakdownPoint } from "@/lib/org-demo-mock";

export interface OrgActivitySummary {
  topActivities: Array<{ name: string; participants: number; hours: number; value: number }>;
  skills: SkillBreakdownPoint[];
  sdgs: SdgBreakdownPoint[];
}
