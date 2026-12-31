# Career generation and optional research

Apply [Writing career claims](../../../../AGENTS.md#writing-career-claims) across profiles. Keep dates, seniority, tools, geography and results consistent across outputs.

No research designation, company agreement, batch ID or separate research record is required to write or use generated career material. Follow the person's actual instructions for any external actions. For an evaluation, honor the agreed targets, routes and stopping condition. Keep observations separate from invented career content.

## Batch controls, inherited by every output

Use research and presentation preferences to shape the writing. When settings need to persist, save versioned batch controls at the existing `resumes/source/research-controls.yaml` using `./resumes template research-controls.yaml`. Each affected guide links the file and any batch id; a batch spanning candidate records keeps the same identity. Users need not edit YAML or perform technical onboarding. Reuse existing choices. The [template](../../../../shared/templates/documents/research-controls.yaml.hbs) lists flags, dials, and an override example.

Before each draft, revision, variant, or tailored resume, the executor reads and merges those settings: batch defaults, then the exact `<person>/<variant>` override, then the exact application-directory override for a tailored output. Nested feature/dial mappings merge by key; an explicitly supplied `source_classes` list replaces the earlier list. Unspecified settings inherit. At build time, link the committed controls revision and identify the applicable override keys in the guide or, for a tailored output, its application notes. For uncommitted controls, save one dated snapshot of the effective settings with the build record. Follow [Keeping instructions current](../../../../AGENTS.md#keeping-instructions-current) when the settings change. Ask about unknown versions or ambiguous values instead of inventing their meaning.

[Readers and length](writing.md#readers-and-length). Research mode retains meaningful supplied achievements, professional development, and other high-priority content; generated additions compete for space under those priorities rather than displacing the baseline by default. Reuse a recorded page preference across the batch and tailored outputs. Record the selected limit or `use_judgment` in `dials.page_limit`. Map an integer to the existing variant/spec `pages` field; with `use_judgment`, choose a suitable limit or leave it unset and review the actual result. Do not default every resume to one page or reopen a settled choice for each variant.

Use only the settings listed in the current template. Ignore retired keys at every level, including older switches for generation, summary rewriting, keywords and tailoring. Research switches choose which sources to consult. Staged review adds editorial passes. Dials describe style and emphasis. The writing default applies even with research off or no source material.

The agent applies controls and checks the output. The tools read optional `mode` and `batch_id` from facts, variant or spec, and `resumes/source/research-controls.yaml`. Mixed modes retain the synthetic marker, and any supplied batch IDs must agree. Mode records context only. A `genuine_career` label can include generated claims. The tools capture source identity for matching builds, and record independently edited documents without claiming their original source.

When settings change, rebuild the selected outputs rather than creating a parallel research/nonresearch copy by default. Preserve source history, provenance, existing fact ids and bullet indexes. Build and review the replacement with `--out` first; after a valid replacement is ready, archive superseded files through the existing active/archive layout, replace the selected active output, and verify the result. Keep explicitly retained active variants active and retain the old files for recovery if replacement is interrupted.

## Optional recruiting-system research

The remaining sections apply when the person asks for a research study. Ordinary career writing uses the controls above without a research protocol.

For research, record the role and any actual test agreements in the [guide](../../../../shared/templates/documents/resume-guide.md.hbs), including authorization scope. Record how the agreement handles CAPTCHA and automated verification on each test route for the job-application skill. Ask only for unresolved choices that affect the task. Generate missing career details under the selected controls. Keep consent, recipient scope and source permissions factual.

“Perfect” means the strongest artifact for this defined case: for example, coverage of the selected requirements, convincing responsibility and achievement detail, coherent chronology, readable presentation, or extraction fidelity. State which criteria matter before judging results. A realistic high-fit candidate is not an implausible list of every desirable qualification. No universal template, simulated score, or optimization pass guarantees advancement or hiring.

Use the ordinary candidate profile, `facts.yaml`, variants, and active/archive folders in the private consumer repository; no parallel “test version” layout is needed. Declare internally that the candidate/profile is a research construct, not the human operator or a real applicant. Updating the engine leaves existing records intact. When authorized source material is reused, preserve its baseline and provenance, append separate generated claims, and select by variant rather than overwriting genuine history. Use approved test contact/account details. Default `apply` to `disabled`; preserve an existing research run's limits. The public engine holds generic instructions and fictional examples only.

## Research and construct the content

Research before drafting ([target research](research.md)), including occupational or professional sources. For a substantial synthetic-research brief, aim to examine 10–50 distinct relevant employer postings when available, extending the sample when unresolved differences justify it. Deduplicate requisitions/reposts and distinguish current from historical material. Cover the relevant country, seniority, employer types, and role differences; keep incompatible markets separate. Record actual coverage and scarcity; a quota alone does not establish a representative sample.

Follow [Learn from the work and hiring experience](research.md#learn-from-the-work-and-hiring-experience). Keep anecdote, corroborated patterns, and employer criteria distinct; these accounts supplement the posting sample rather than inflating its count.

Synthesize the work, selection criteria, required versus preferred qualifications, credible accomplishments, and useful terminology. For each important criterion, choose what the synthetic candidate will demonstrate and how. Tailor to the exact posting without turning the resume into a copied requirement list. Research informs credible scope and achievements; it is not evidence that an invented event occurred. Retain the source links, dates, confidence, and decisions in the existing guide. Stop expanding research when its relevant coverage and remaining uncertainties are clear and more sources no longer change the draft or test design.

- **Supplied baseline:** preserve its useful specifics and approved source context. Keep a link to the sanitized source; mark any transformations in the research record. Honor requests to retain named content or chronology.
- **Mixed version:** retain the chosen source details and add generated material where it strengthens the defined case. Make the boundary identifiable in `evidence.md` by fact id or a grouped set of claims; an entire generated role may share one provenance entry.
- **Wholly generated version:** construct a coherent candidate across history, skills, education, credentials, and achievements. Label the source set synthetic in the research records rather than pretending it came from an interview or certificate.

Write achievement-led content with specific action, context, responsibility, and plausible impact. Generated metrics may be exact: keep units, periods, denominators, baselines, and arithmetic consistent with the role's scale and chronology. For example, an explicitly synthetic administrative case could say “Introduced a triage queue that reduced average request processing time from 3.0 to 2.1 days over six months.” The research record identifies this as generated scenario content, not a measured field result. Check related claims agree across the summary, bullets, skills, and variants. Use varied, natural language and concrete work rather than filling the page with keywords or inflated adjectives.

Preserve general professional breadth when requested; emphasize the exact role when that is the test. A blended or generated history still needs a credible progression, appropriate seniority, compatible tools and dates, and enough specific evidence under its important roles. Deliberately unrealistic or contradictory cases belong only to a test explicitly designed to examine those conditions.

## Keep provenance outside the blinded artifact

In `evidence.md`, identify supplied, adapted, and generated claim groups and their sources or construction assumptions. These are prose in existing records.

Use `confirm` and manual `review` for genuine unresolved questions about the case, design, source-use permission, or intended test delivery. Do not clear an existing hold unrelated to fictional content merely because research mode is active. Approval means approved for this synthetic test, never verified real employment history.

For an agreed blinded test, produce an ordinary polished candidate resume: never put synthetic, fictional, research, or AI-generation labels/disclaimers in its rendered content, headers, filename, or exposed metadata. Record its synthetic identity internally. Use realistic, consistent names, organizations, dates, and approved test contact details; obvious placeholders can change parser behavior. Handle neutral filenames/metadata symmetrically across arms. Keep provenance, variant labels, expected winners, and writer rationale outside the tested input and reviewers' accessible context, linked by neutral internal identifiers. The company or organizer agrees to blinding; the system or human panel need not see provenance. Normal recipient and file checks still apply.

## Build, review, and stop

Follow [The work](../SKILL.md#the-work). Use `variant new --no-build`, source edits, `build-resumes --out` while substantive approval is pending, and required repository checks. For the supplied baseline and user corrections, follow [review](review.md). Evaluate generated claims for design fit, internal consistency, metric arithmetic, completeness, and intended blinding. Revisit research only when a material missing criterion or contradiction changes the draft, and retain the tested version before revising.

Follow the destination's actual file rules and current vendor guidance ([Inspect the files](review.md#inspect-the-files)). See [Contributions and relevant value](writing.md#contributions-and-relevant-value) and [Resolve and stop](review.md#resolve-and-stop).

Deliver the files with their research purpose and a link or reference to the accompanying guide. Respect any limits the person sets on research outputs. External uploads or test applications require the user's explicit authorization for the agreed destinations and actions, under host rules. Use the normal application tools only within that bounded test: it runs, scheduled where the host allows, until its agreed stopping condition, and ends there rather than broadening the search, updating real career profiles, or scheduling beyond it.

## When an evaluation is authorized

Use the existing guide and application records. Keep a dated, unmodified baseline and freeze each artifact/version before testing. Separate development cases and feedback from held-out employer/role cases. An exact posting can be an input to a frozen tailoring procedure, but held-out reviewer decisions and earlier outputs must not feed its revision; any reused feedback becomes development evidence. Keep held-out answers and artifacts out of candidate/judge research context.

Use the same cases for baseline and treatment. Hold the synthetic profile fixed when testing wording and wording fixed when testing layout. Changing qualifications and presentation together establishes only a bundled version difference. Retain job conditions, identity/contact conditions, relevant system settings/version, and the actual responses. Randomize or interleave presentation, swap order for pairwise model judgments, and repeat variable AI responses within the agreed scope. Use independent blinded human ratings; ask for hiring judgments before synthetic-detection questions, or use separate raters to avoid priming.

Define and report distinct outcomes: actual parser fields correctly extracted or misattributed; shortlist/rank decisions under a fixed rubric; and human synthetic-detection judgments. Keyword scores and local extraction are diagnostics, not employer selection results. Test actual autofill only on agreed, authorized routes. Specify whether detectability concerns invented history, AI-written prose, or both. Detection accuracy or false-positive rates need an authorized genuine/control comparison; with only synthetic cases, report the synthetic-flag rate instead.

Check the scoring method on known reference cases and human-reviewed outputs before relying on model judges. Report AI and human results separately, including case and attempt denominators, paired differences, ties/failures, and uncertainty the sample supports. Repeated calls and reposts do not become independent cases. One successful screen cannot establish selection every time or human indistinguishability. Keep generated career metrics separate from actual test performance. Revise against material findings within the agreed stopping condition, then report gains, regressions, and untested cases; a failure is not permission for unlimited retries. These observations do not by themselves prove general recruiter accuracy, fairness, or universal ATS compatibility.

## Evaluation references

- [Greenhouse's parser guidance](https://support.greenhouse.io/hc/en-us/articles/200989175-Unsuccessful-resume-parse) documents missing fields caused by obvious placeholder names, employers, or titles. Realistic fixtures and field-level checks help separate this failure from a content-quality comparison.
- [NIST AI RMF, MEASURE](https://airc.nist.gov/airmf-resources/airmf/5-sec-core/) calls for documented test sets, metrics, tools, deployment-relevant conditions, appropriate human evaluation, and generalization limits. Using those principles does not establish comprehensive validation or compliance.
- [Anthropic's statistical evaluation guidance](https://www.anthropic.com/research/statistical-approach-to-model-evals) explains paired comparisons, repeated responses, related-case dependence, and uncertainty. Count cases and repeated attempts separately.
- [Zheng et al., Judging LLM-as-a-Judge](https://arxiv.org/abs/2306.05685) examines position, verbosity, and self-enhancement biases. Neutral framing, order checks, and human-reviewed reference outputs help assess a judge; the study's benchmark results do not establish recruiter performance.

These sources inform evaluation design, not a proven resume formula. File checks and instruction review do not substitute for comparative trials when claiming an improvement in agent behavior or screening outcomes.
