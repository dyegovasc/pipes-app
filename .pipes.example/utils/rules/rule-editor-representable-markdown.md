---
title: Editor-Representable Markdown
description: Keeps project records free of six Markdown constructs that the Pipes Local editor cannot represent, and gives the equivalent form of each.
version: 1.0
rule_type: validation
applies_to:
  - records
enforcement: binding
enforced_by: [model, hook, ci]
hooks:
  - event: PostToolUse
    matcher: Edit|Write|MultiEdit
    script: hook-check-record-markdown.cjs
gate_relevance:
  evaluates_gates: false
  required_for_gate_types:
    - deterministic
---
# Rule: Editor-Representable Markdown

## Requirement

Do not write the constructs of the table below in the body of a project record. They are valid Markdown, but the Pipes Local editor cannot represent them, so it shows the affected part as raw source. Write the suggested form instead.

A project record is a `{prefix}*.md` file in one of the eight areas under `.pipes/project/`: `00-notes`, `01-intents`, `02-specs`, `03-missions`, `04-plans`, `05-decisions`, `06-outcomes`, and `07-artifacts`. The `config.md` file of an area is not a record.

| Construct | Detection | Suggested form |
| --- | --- | --- |
| Paragraph after a nested list in a list item | A line at the content indent of a list item, after a blank line, after a nested list of that item | Move the text into the first line of the item, before the nested list, or make it a nested item |
| Ordered list that does not start at 1 | The first item of an ordered list that starts a block has a number other than 1. A numbered line inside a paragraph is not a list. An item that continues a list is not a first item | Start each ordered list at 1, and split steps with headings and lists that each start at 1 |
| Colon before a name in prose | A colon that no backslash escapes, after a character that is not a space and not a colon, and before an ASCII letter, as in `/api/:id` or `catalogue:pin`. The text `std::fs` and `:smile:` are not reported | Put the text in inline code, or escape the colon as `\:` |
| Pipe in inline code in a table cell | An unescaped pipe inside inline code in a table row | Escape the pipe with a backslash |
| Hard line break | A paragraph line that ends with two or more spaces or with a backslash, and is followed by a paragraph line. Headings and table rows are not reported | No equivalent form exists. Use two paragraphs or two list items, which adds space between the lines |
| Indented code block | A line indented four or more spaces past the content indent of its container, after a blank line, that does not continue a paragraph | A fenced code block |

The hard line break has no equivalent form. The nearest form is two paragraphs or two list items. The difference is that the editor shows a blank gap between them, where a hard break shows none.

The scan ignores fenced code, inline code, HTML comments, link destinations, autolinks, and the comment directives that Pipes Local writes. It reads a table row for the pipe construct before it ignores inline code.

## Enforcement

`binding`. The `hook-check-record-markdown.cjs` PostToolUse hook returns each new finding to the agent in Claude Code sessions. It reads the file, never blocks a write, and never writes a file. `validate-project-records.cjs` reports each finding with the code `editor-unrepresentable`. The finding is an error when the `created` date of the record is after the cutover date in `.pipes/utils/state/editor-representability.json`, and a warning in every other case. `generate-catalog.cjs` writes the cutover file once for a workspace that has this rule.

## Checks

- Write the suggested form for each construct of the table when you write or change a project record.
- Run `node .pipes/utils/scripts/validate-project-records.cjs` after you write a project record, and correct each `editor-unrepresentable` finding in the text that you wrote before you report the write complete.
- Treat the findings that the hook returns after a write as part of the write. Correct them in the same turn.
- Do not change text that you did not write to remove a warning, unless the user puts that text in scope under `rule-scope-control`.
- Do not hide a construct from the check with a different trick. If a construct has no suggested form, use the nearest form and tell the user what changes.
- Footnotes and email autolinks are not in this rule. The editor handles them as raw blocks.
