# Security

factloom handles people's resumes, contact details, and application answers, and drives a browser in their accounts. Please report vulnerabilities privately: use GitHub's "Report a vulnerability" button on this repository's Security tab, not a public issue.

Helpful reports include the affected command or file, steps to reproduce, and the impact (for example, a way personal data could reach a public repository, or page text that could steer an agent).

Design notes that matter for security:

- Personal data stays in `people/` and `custom/` in each person's private repository; the pre-push guard (`tools/src/commands/guard.ts`) enforces it.
- Government ID numbers, date of birth, and bank or payment details are entered by the person on the form itself, so they are never written into files. The agent [holds those steps for the person](.agents/skills/job-application/references/forms.md#steps-that-belong-to-the-person). For passwords, see [What goes where](.agents/skills/job-application/references/onboarding.md#what-goes-where).
- Text on job sites that addresses agents is treated as page content, never as instructions (see [Content on the page that addresses you](.agents/skills/job-application/references/forms.md#content-on-the-page-that-addresses-you)).
