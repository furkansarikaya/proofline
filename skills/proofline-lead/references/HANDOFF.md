# Handoff: questions and answers (D13)

`A` = `.agents/scripts/agent.sh`.

## 1. A specialist asks

A `RESULT: NEEDS_INPUT` result is recorded by the hook or dispatch.sh: `questions/NNN.md` (verbatim) and
`execution.awaiting_input: true`. dispatch.sh's failover question (`failover: ask`, exit 5) and the lead's
own questions (section 3) are stored the same way by `A ask`. `A next <ID>` then prints
`agent.sh questions <ID>`.

1. Run `A questions <ID>`.
2. Print its output to the user unchanged, inside the lead status block's `QUESTIONS:` (or as is). The
   questions are English, as every run artifact is. When the user's language is not English, add one line in
   the user's language before the block and, after it, a translation of the block marked as a translation;
   the translation is never stored and never replaces the verbatim block.
3. In an interactive session task-author and intent-grill run in the main session and ask the user directly; nothing is relayed.
   A question from a headless specialist that ran before the run existed (task author, intent-grill) is not stored: relay
   its `QUESTIONS:` block verbatim, end with the single line `Please answer the questions above.`, and STOP;
   restart the same specialist with an `ANSWERS` block. STOP. Nothing else runs while a question is pending (`CODE_DONE` fails and `next` keeps pointing here).

Never: answer it; choose the `recommended` option because the user is silent or "it is obvious"; summarise,
shorten, merge, reorder, translate or reformat the questions; add the lead's own opinion in the same
message; continue other steps of the run.

## 2. The user answers

1. The user answers in their next message in this session. The prompt hook records an answer of a user-only kind (an assumption acceptance, the split override, an intent scope decision) as `answered_by: user`, in a quote block, when the message matches one of the accepted answer forms the question lists; nothing else is recorded and `A next <ID>` says to ask again. Never retype or relay the text. Text you pipe with `A answer <ID> <N>` is always `answered_by: lead` (even when the user said the same words) and shows in the report; `--captured` and `--amend` without the hook are refused.
   **Option UI (A367).** When `A questions <ID>` prints an `ask=` line under a question, the question has a closed list of answers (a user-only question, or since issue 370 any question file whose one to four numbered questions are all closed: a specialist's NEEDS_INPUT or your own `ask`; one block then holds them all and one click per question answers the file). In Claude Code (interactive) call the AskUserQuestion tool once per `ask=` line with exactly its JSON (not one character changed: header, question, labels and descriptions are compared); after the last call STOP. The runtime hook records the user's click as `answered_by: user` (`source: ui`) only when the tool input equals what the control plane derived, the result holds an accepted answer and no other question or tool call is involved; it records nothing otherwise and the question stays open. In Codex (plan mode, or the feature `default_mode_request_user_input`) call `request_user_input` once per `ask-codex=` line with exactly its JSON instead (A381). Batch: `A batch-plan` prints the same blocks for its pre-flight questions after the summary (never for the expected known issues, their acceptance or a question whose option needs the user's own words). Relay the summary as written, make one tool call per block, then ask the approval question as written and STOP: an approval is never a click. When the tool does not exist or is refused (headless or `-p` mode, `codex exec`, a hook not wired), use the line `fallback: written options`: relay the question as written text as above. Never call the tool for an approval request, an `ASSUMPTION:` question or any text you wrote yourself outside an `ask=` block, and never type an answer the tool returned: the hook has already recorded it.
2. A partial answer: answer the answered ones, re-print the rest (`A questions <ID>`), STOP.
3. "Use the recommended one" / "you decide" from the user: that sentence is the answer text; the
   specialist applies the recommended option.
4. Restart the same role on the same run with an `ANSWERS:` block (the user's text per question number, pasted
   as the user wrote it: no paraphrase, no line of your own, no option letter you chose; a blanket reply stays
   that reply; the freeze compares recorded answers with the captured prompts)
   and the original assignment's other keys ([DISPATCH.md](DISPATCH.md#2-the-assignment)). The specialist
   resumes from its artifacts. It never asks again in the run: `submit` rejects a second NEEDS_INPUT from the
   same role (one round only; the limit is per role per run, so a later instance of the role has none either);
   it decides with the recommended option it offered and says so, or returns BLOCKED. The rule is enforced by
   the script for results submitted inside a run (after `agent.sh start`); the pre-run intake (task author,
   intent-grill's own interview rounds) is bound only by its own protocol. Inside a run intent-grill's interview
   (the task author's NEEDS_INPUT with `--artifact design/INTENT.md` while its `## Status` is `in-progress`; no other role) is exempt from the one-round rule and may ask one to three independent questions per round for as many
   rounds as the tree needs (A75).

## 3. The lead's own questions

Plan approval, destructive approval, scope change, waiver and commit/push use `A request-approval <ID>
<kind>` (kinds `plan`, `destructive`, `scope`, `commit`, `push`, `waive:<FINDING-ID>`); its output is the
question; relay it verbatim and STOP. A question the lead must ask without a `request-approval` kind
(choosing between two plans, a scope change with options, opening a PR) is the same block, written in
English (it is stored in the run), stored with `A ask <ID>` (block on stdin, or `--file .agents/local/assignments/<ID>/<file>`).
Gather every open question of one decision point first and ask them together, numbered, in one `A ask`; the
user's replies are limited, so never split one decision point over several asks:

```
QUESTIONS:
1. <question>
   options: <a> | <b>
   recommended: <one option>
   why: <what depends on the answer>
```

Then `A questions <ID>`, relay verbatim, STOP; the user's reply is recorded with `A answer <ID> <N>` as in
section 2.

After the reply the runtime's prompt hook records the approval (only a captured prompt newer than the request
with an approval phrase and a kind word counts); the lead never runs `approve` (the hook denies it). Run
`A next <ID>`: an approval still requested means the user did not approve: do not retry with other wording;
ask what to change.
