import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import YAML from "yaml";
import { dataLayers } from "./layers.ts";
import { repoRoot } from "./repo.ts";

/** The pipeline numbers every command reads instead of hardcoding: see shared/pipeline.yaml. */
export type PipelineConfig = {
  follow_up_days: number;
  stale_queue_days: number;
  hours_per_year: number;
  guide_research_days: number;
  /** `run start` treats a run log written to within this many minutes as another activation still at work. */
  run_active_minutes: number;
  /** A batch is full after this many applications submitted or held, or this many minutes; 0 turns a limit off. */
  batch_applications: number;
  batch_minutes: number;
  /** After a pass over the searches that found nothing new, with nothing left to work, `run start` advises waiting this long. */
  leads_rest_minutes: number;
  /** `run start` backs a worker off after this many failures in a row of one capability. */
  capability_failure_limit: number;
  /** The first backoff after the limit, doubled with each further failure, up to the maximum. */
  capability_backoff_minutes: number;
  capability_backoff_max_minutes: number;
  /** How long an employer's independent verification clears later applications on the same route. */
  employer_verification_days: number;
  /** A queue item one worker claimed stays out of other workers' way for this many minutes. */
  queue_lease_minutes: number;
  /** A queued posting whose stated close date is within this many days is suggested ahead of the rest. */
  closing_soon_days: number;
  /** Days before a hold on the site or the tools (upload, site, other) is worked again, by how often it was held. */
  hold_retry_days: number[];
  /** Days before a hold that waits on the person is looked at again, when no answer has freed it sooner. */
  hold_person_days: number;
  /** Days an unsent application, a queued posting, or a step pending on a sent one stays open before it closes itself. */
  open_days: number;
  /** Unsent applications that stay open at most; past that the oldest close themselves. */
  open_limit: number;
  /** Queued postings that stay at most; past that the oldest close themselves, the person's picks last. */
  queue_limit: number;
  /** The try at which `app hold` closes the application instead of holding it again. */
  hold_limit: number;
  /** Unfinished applications `queue next` hands out in a day before it leaves the rest for when leads run out. */
  revisits_per_day: number;
  /** Minutes between the commits commands make of changed records on their own; 0 turns that off. */
  checkpoint_minutes: number;
  /** Follow-ups sent on one application at most, and how many days late one still helps. */
  follow_up_limit: number;
  follow_up_lapse_days: number;
  /** What `build-resumes` and `tailor` report a resume as falling below; a floor, not a judgment of the writing. */
  resume_floor: { bullets_per_entry: number; bullets_total: number; bullet_words_min: number; bullet_words_max: number };
  score: {
    weights: { must_haves: number; pay_ok: number; arrangement_ok: number; location_ok: number; seniority: number; preferred: number };
    seniority_credit: { match: number; stretch: number; over: number };
    /** The lowest score worth applying to when the person has no `prefs.min-fit` answer. */
    minimum: number;
    /** The share of must-haves below which a posting is skipped whatever its score. */
    must_haves_minimum: number;
  };
};

const DEFAULTS: PipelineConfig = {
  follow_up_days: 7,
  stale_queue_days: 10,
  hours_per_year: 2080,
  guide_research_days: 90,
  run_active_minutes: 15,
  batch_applications: 3,
  batch_minutes: 45,
  leads_rest_minutes: 120,
  employer_verification_days: 90,
  queue_lease_minutes: 60,
  capability_failure_limit: 3,
  capability_backoff_minutes: 30,
  capability_backoff_max_minutes: 240,
  closing_soon_days: 7,
  hold_retry_days: [1, 3, 7],
  hold_person_days: 7,
  open_days: 14,
  open_limit: 50,
  queue_limit: 100,
  hold_limit: 4,
  revisits_per_day: 20,
  checkpoint_minutes: 10,
  follow_up_limit: 2,
  follow_up_lapse_days: 21,
  resume_floor: { bullets_per_entry: 1, bullets_total: 4, bullet_words_min: 4, bullet_words_max: 45 },
  score: {
    weights: { must_haves: 35, pay_ok: 10, arrangement_ok: 10, location_ok: 10, seniority: 20, preferred: 15 },
    seniority_credit: { match: 1, stretch: 0.6, over: 0.5 },
    minimum: 65,
    must_haves_minimum: 0.5,
  },
};

/** The pipeline config files in merge order: shared/pipeline.yaml, then custom/pipeline.yaml. */
export const pipelineLayers = (root = repoRoot()): string[] => dataLayers("pipeline.yaml", root);

function merge(base: PipelineConfig, raw: Partial<PipelineConfig>): PipelineConfig {
  return {
    ...base,
    ...raw,
    resume_floor: { ...base.resume_floor, ...(raw.resume_floor ?? {}) },
    score: {
      weights: { ...base.score.weights, ...(raw.score?.weights ?? {}) },
      seniority_credit: { ...base.score.seniority_credit, ...(raw.score?.seniority_credit ?? {}) },
      minimum: raw.score?.minimum ?? base.score.minimum,
      must_haves_minimum: raw.score?.must_haves_minimum ?? base.score.must_haves_minimum,
    },
  };
}

/** The pipeline numbers: defaults, then shared/pipeline.yaml, then custom/pipeline.yaml, so a partial or missing file still works. */
export function loadPipelineConfig(root = repoRoot()): PipelineConfig {
  let config = DEFAULTS;
  for (const path of pipelineLayers(root)) {
    if (existsSync(path)) config = merge(config, (YAML.parse(readFileSync(path, "utf8")) ?? {}) as Partial<PipelineConfig>);
  }
  return config;
}
