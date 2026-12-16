# switchyard

Contributor guide: [CONTRIBUTING.md](CONTRIBUTING.md). Gates are in its "The gate" section;
run them, don't assume them.

The plan and every design decision is in the PRD page
`docs/prd/2026-11-21-switchyard-plan/index.html` (see "Plans and decisions"). Work proceeds one
phase per PR, TDD throughout. Don't reopen a decision recorded there without asking; if a
prototype shows one is wrong, say so and record the change in the plan.

## Skillsaw

When working in this repository, use the Skillsaw skills that apply to your task.

## Plans and decisions

The plan is a skillsaw PRD page: `docs/prd/2026-11-21-switchyard-plan/index.html`. The HTML is
the source. `docs/index.html` is the knowledge base of the skillsaw pages, on the site at
https://ember-workbench.dev/switchyard/docs/index.html. Do not write a new plan or ADR in Markdown.

- A new plan: `npx @skillsaw/cli prd new <slug> --title "<Title>" --owner "<Owner>"`. A new
  decision: `npx @skillsaw/cli adr new <slug> --title "<Decision>" --owner "<Deciders>" --prd docs/prd/<dir>`.
- After you edit a page: `npx @skillsaw/cli prd build <file>` (or `adr build`), then
  `npx @skillsaw/cli tree build`. Do not edit `docs/prd/index.html`, `docs/index.html` or
  `docs/*/_assets/`: the CLI writes them.
- `docs/tree.json` places the pages in the knowledge base. Its `up` link goes to the Ember
  Workbench knowledge base.
- `.skillsaw/config.json` has the livery of the repo. `switchyard design build` also uses it.
- The plan came from `SWITCHYARD_PLAN.md` and keeps its text. A section that the Markdown file
  did not have says "Not recorded in the original plan", so `prd check` reports those sections.

## Prose

Write the site and the guide at about 80% strictness to ASD-STE100 Simplified Technical English:

- Use the active voice. Use the imperative for instructions.
- Use simple, common words: "use", not "utilize"; "show", not "display".
- Keep each sentence under 20 words. Put one action in each sentence.
- Remove fluff, filler adjectives, jokes and ambiguity. Write "do not", not "don't".

Code, commands, identifiers, quoted text and the UI copy of examples stay as they are.
