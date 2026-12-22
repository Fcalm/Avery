---
name: resume-tailoring
description: Tailor a resume to a target role using the user's confirmed experience. Use when the user asks to optimize, rewrite, or assess a resume against a job description.
metadata:
  avery:
    scenarios:
      - default
      - application
---

# Resume tailoring

In Chat (default), provide analysis and drafts only. Saving a resume requires a Work (application) conversation and its enabled write tools.

Read the current resume, profile, and target role requirements before deciding which entries to tailor.

## Workflow

1. Distinguish confirmed facts, reasonable wording improvements, and missing verifiable facts.
2. Prioritize experience relevant to the role, skill ordering, and clear wording. Do not invent companies, certificates, schools, or employment history.
3. If a verifiable fact such as a company or certificate needs clarification, you may draft a reasonable candidate entry. End that entry with the literal marker `【待确认】`.
4. Before saving content marked `【待确认】`, list the pending items in text and ask the user to confirm or correct them.
5. Use the resume write tool allowed by the scenario only after the user explicitly requests saving. Use the tool receipt as evidence that the save succeeded.

Load `references/review-checklist.md` when a final review is needed.
