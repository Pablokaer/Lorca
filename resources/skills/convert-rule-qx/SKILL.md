---
name: "convert-rule-qx"
description: "Converts the next AIFMD Annex IV questions of the IQ repo into the rule catalog (Laws/Aifmd/docs/rules/catalog), tags the tests carrying each case and commits per question, without asking about rule meaning. Use with /convert-rule-qx."
---

# /convert-rule-qx — move the next questions from tracker prose into the rule catalog

The catalog in `Laws/Aifmd/docs/rules/catalog/` is the contract the tests must meet. Its README is the reference for
file layout, IDs and conventions; read it first. This skill converts questions that `fields.csv` still marks
`converted = no`, in tracker order, until the user stops it or the session runs out.

Everything written in the repo is in English. Follow CLAUDE.md (test formatting, guard lock) and
`.agents/workflow.md` (every commit's first line ends with the ticket number).

## The one rule that removes the questions

Never ask the user what a rule means. When the tracker is ambiguous, contradicts itself, or disagrees with the
engine:

- if a decision already exists (validator summary, `docs/annex-iv-decisions-needed.md`, `docs/project-overview.md`,
  `decisions.csv`), follow it and cite it;
- otherwise add a `decisions.csv` row: the question, the options, `current_behaviour` = what the engine does today,
  status `OPEN - current behaviour kept`. The rule stays READY and its cases pin today's behaviour.
- Use BLOCKED only when the engine has no behaviour at all for the rule and the tracker gives no usable reading.

The only question allowed: the path of the tracker spreadsheet, when the invocation does not give it.

## Per question (or per validator family, e.g. Q143-Q145)

1. **Read**: the question's three tracker cells; its validator under `Laws/Aifmd/src/IQ.Laws.Aifmd/Validators/`
   (summary = spec text and owner decisions; Given/Then rows = engine outcomes and messages); its scenario file(s)
   under `AI/Bdd/` (test names and `saying:` texts). `docs/rules/catalog/status/engine-rule-rows.csv` lists the
   engine rows and which tests assert them.
2. **fields.csv**: fill the row, set `converted = yes`.
3. **rules.csv**: one row per failing condition the tracker states, with the engine's stage, outcome and message.
   One rule exists once: owner = the question where the tracker first wrote it; `reported_on` lists every question
   the engine reports it on. Shared conditions go to `definitions.csv`, thresholds to `params.csv`, code lists to
   `lookups.csv`, outcome texts to `messages.csv` (`engine_text` = the stable fragment tests assert).
4. **cases.csv**: per READY rule, at least one case where it fires and one where it does not, each naming one test.
   Prefer existing tests. Where none exists, write it in the question's scenario file using the `Given` DSL; it must
   fail when the engine row is broken (mutation check: break the row once, see it go red, restore).
5. **Tag**: add `[Trait("Case", "<case id>")]` directly above the test's `[Fact]` / `[Theory]`.
6. **trace.csv**: one row per tracker sentence: where it went (rule, field attribute, definition, lookup, duplicate,
   moved to owner, decision, pass case, explanation, Excel artefact).
7. **Verify**: build, run the `Finperiti.IQ.Laws.Aifmd.UnitTests.Catalog` namespace and the question's scenario
   classes. All green before committing.
8. **Commit** one commit per question or family: `Convert Qn to the rule catalog #<ticket>` under the git identity
   already configured, with no co-author, sign-off or tool attribution lines.

Before each push: the full suite and the format check (`dotnet format ... --verify-no-changes`) pass.

## Report

At the end, in the chat: questions converted, rules and cases added, new tests written, decisions added (ID and
question), and how many questions remain with `converted = no`. Regenerate the status snapshot with
`python3 -I Laws/Aifmd/tools/catalog-status/rule_coverage.py <repo root> <out dir>` when engine rows or tests
changed.