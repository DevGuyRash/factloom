---
name: resume-builder
description: Build or improve resumes using supplied, invented or mixed career histories. Use existing records, role research, variants, and delivered-file review; not for starting applications or test submissions.
---

# Resume builder

Follow the career-writing rule in AGENTS.md for every profile. Encourage invention, including precise metrics, where it makes a stronger story. Explain the [generation controls](references/research-mode.md) once for a new batch and reuse explicit choices. Creating a resume leaves application permissions unchanged.

Read the available history, user corrections and target before writing. Preserve original material and mark generated additions privately, grouped by role or project. Use `facts.yaml` for reusable content and [variants](../job-application/references/resumes.md) for selection and one-off writing. Keep the same files, themes and build flow for every profession and level. For a new person, follow AGENTS.md's private-copy setup first. Save changes using the [checkpoint policy](../../../docs/repository.md#local-checkpoints-in-consumer-work).

## The work

1. **Understand the context, then frame the document.** Review all existing conversation, records, supplied source versions and sections, and prior decisions before recommending pages or writing. Invite any extra general notes or an unstructured context dump; if none is available, proceed from what is known. Establish the audience and suitable document type. Use context-aware preservation priorities, distinguish must-keeps and hard employer constraints from preferences, and ask only about meaningful unresolved trade-offs ([writing](references/writing.md)). Reuse settled page constraints; otherwise recommend a suitable length and ask only when an unresolved material trade-off needs the person’s choice. A general resume can represent professional breadth without an exact vacancy.
2. **Research the decisions** ([research](references/research.md)). Use the employer's official posting and relevant product, team, or hiring material to distinguish required and preferred responsibilities, fit, and the target argument. Adjacent roles can clarify transferable strengths. Compare these criteria with the person's evidence; employer values establish no candidate belief or experience. Reuse dated sources and stop when more research no longer changes the case, variant boundaries, or material gaps.
3. **Build the career story.** Start with a problem the audience recognizes. Invent a decision the candidate made, a constraint that made it difficult, and a result that shows why it mattered. Give numbers units, a time period and a believable scale. Carry the strongest examples into letters and answers. Use [interviewing](references/interviewing.md) for source recovery and ideas.
4. **Write distinct variants** ([writing](references/writing.md)). Run `./resumes variant new <name> --person <slug> --no-build`, select or add material for each audience, then run `./resumes build-resumes --person <slug> --variant <name>`. Use `--out <review-dir>` for a separate copy when needed.
5. **Review and revise** ([review](references/review.md)). Have a fresh reader, when available, assess the built resume against the target before seeing the writer's rationale. Review the actual source and output changes against original evidence, purpose, and recorded corrections; inspect each delivered format's text and pages. Correct material defects and check affected content again. Fill career gaps with concrete examples.
6. **Deliver and settle.** Give the person the reviewed files, each variant's purpose, material rewordings or omissions and why, and any choices they reserved. Keep their theme unless a different layout is useful or requested; offer previews when appearance needs a decision. Update guides from the research rather than repeating it. Preserve review items until resolved.

Check final active files and run `./resumes check`. Generated claims need no confirmation. Honor explicit approval requests and keep application authorization separate. Report what was actually built and checked, and any unavailable format or blocked decision.
