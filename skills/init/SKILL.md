---
name: init
description: "Set Odin up in a repository with odin init: show the dry-run diffs, ask solo or team, and write only after the developer says yes. Use when the developer wants to set Odin up, start using Odin in a repository, choose or switch how .odin/ is git-ignored, or settle an ambiguous test runner in .odin/config.json."
allowed-tools: Bash(*), Read, ask_user_question
---

# Init

## Read First

This skill sets Odin up through one command, `odin init`. The command prints one JSON envelope. Read `status`, `summary`, `data` and `diagnostics` from it.

Never run `odin init --write` before the developer says yes. Never edit `.gitignore`, `.git/info/exclude` or `.odin/config.json` by hand: `odin init` writes them, each file whole. The one exception is step 5's `runners` entry, after the developer approves its exact JSON.

A broken envelope (`status: "broken"`, exit 2) means the call could not run: not a git repository, a bad flag, or a `.odin/config.json` the parser rejects. Show its `summary` and stop. It is never "nothing to change".

Running this skill again shows the diff for the profile the developer picks, then asks again. It changes no other config key: a valid `.odin/config.json` keeps its settings.

In a linked worktree without its own config, the main checkout's settings already count. When a diagnostic says so, tell the developer that a config written here replaces them in this worktree only, and offer to run `odin init` in the main checkout it names instead.

## Steps

1. Run `odin init`. It is a dry run: it writes nothing.
2. Show the developer every diff in `data.changes`, one file at a time, with its `path` and `action`. Show every line of `diagnostics` too: a test whose runner Odin cannot tell is listed there, to settle in step 5. When every `action` is `none`, say so, and still ask the profile in step 3: the developer may be switching to team.
3. Ask solo or team with one `ask_user_question`, one option per profile, each explained in one line:
   - **Solo**: ignores `.odin/` for this clone only, through `.git/info/exclude`. Teammates see nothing.
   - **Team**: ignores `.odin/` in `.gitignore` but keeps `.odin/config.json`, `.odin/config.schema.json`, the standing decisions under `.odin/decisions/`, the ratchet baselines in `.odin/ratchets.json`, the ratchet rules under `.odin/rules/` and the Defect Memory lessons under `.odin/lessons/`, so the team shares one config, one set of decisions, one set of ratchets and rules, and one Defect Memory.

   The first dry run used solo. When the developer picks team, run `odin init --profile team` and show its diffs before going on. When the chosen profile's dry run shows every `action` as `none`, say Odin is already set up that way and skip to step 5.

   Switching from solo to team may also remove the `.odin/` line from `.git/info/exclude`: show that diff, say the line may be the developer's own, and pass on the warning in `diagnostics` about branches without the new `.gitignore`.
4. Ask before writing. Only after the developer says yes, run `odin init --profile <profile> --write`. On no, stop: nothing was written (do not show the first-time tour). After the write, remember `data.first_time` from this `--write` envelope (a later rerun reports `false`) and show the `changes` it reports. They are the diffs the developer saw.
5. For a test whose runner Odin cannot tell, you may add the `runners` entry its diagnostic names to `.odin/config.json`. Show the exact JSON first, and edit only after the developer says yes. Then rerun `odin init` to check the config.

   Also check `data.suite` (`{ detected, configured, from, script }`). When `configured` is `null` and `detected` is a word list (for example `["pnpm", "test"]`), tell the developer the detected command and its `from` source, when `data.suite.script` is not `null` show it on its own line (for example `` `pnpm test` runs: `<script>` ``) before asking so they can spot anything unexpected, explain that saving it lets Odin record verified full-suite runs made through `odin queue` for acceptance and pull-request checks, and show the exact JSON array `"suite": { "command": <detected> }`. Ask via `ask_user_question` with three choices: save the detected command, use a different command, or skip for now. Never write `suite.command` without a yes; on yes, run `odin init --profile <profile> --suite '<command words>' --write` (single-quoted; write `'` as `'\''`) and show the reported `changes`. Odin runs the command without a shell, so `odin init` refuses one with `&&`, `|` or `>`: offer to put its steps in one project script. Write a Windows path with `/`.

   When the verdict is `uncertain` and the `summary` says a saved command cannot run as it is, show the diagnostic that names it. Ask for a command that works, then replace a bad `suite.command` with `odin init --profile <profile> --suite '<command>' --write`. A bad `mutation.command` is the developer's to correct in `.odin/config.json`.

   Check `data.mutation` (`{ detected, from, configured, note }`) too: when `configured` is `null`, show any `detected` proposal (with `from`) or `note` (such as `mutmut` needing a project script) for `mutation.command`; `odin init` only proposes it and never writes it unasked.

   Show `data.tools` last, unless it is empty: at most five optional tools that would help this repository and are missing. Give each one line: its `name`, what it `adds`, and its `install` command, or its `page` when `install` is `null`. `odin init` itself installs nothing. Ask with `ask_user_question` which of them to install: more than one may be picked, and none is a choice too. A question holds at most four options, so split a longer list over two questions in one call. Run only the `install` commands the developer picks, one at a time, in `folder` (from the repository root) when it is not `null`. A `page`, and a command that starts with `sudo`, is for the developer to do. When an install fails, say so and show its output.
6. If the step 4 `--write` run did not report `data.first_time: true`, show `data.next` and `data.note` as they are and stop.

   When step 4's `--write` reported `data.first_time: true`, close with a short onboarding tour (at most one terminal page, adapted into the developer's language; base text in plain English, assuming no language):
   - **How Odin works** (five lines): (1) talk through what you want, one question at a time; (2) Odin designs one small piece and asks you to approve its contract; (3) it builds that piece, proves new tests fail before the change and pass after, and runs separate reviews; (4) you accept the result or send it back; (5) your plan and decisions stay saved under `.odin/` for the next chat.
   - **What to do next:** open with the exact line `Not sure where to start? Just tell me what you want, in your own words.` (then pick the right stage when the developer replies), followed by the state-based step from `data.start`:
     - `"map"`: show `data.start_item` by its `id` and `title` (shape `{ effort, id, title }`, from `odin map plan`) as the next ready item, or `/odin:wayfinder` when `data.start_item` is `null`.
     - `"review"`: `/odin:deep-review` on current changes or branch commits (`data.next`).
     - `"existing"`: `/odin:discover <your idea>` (build something new), `/odin:diagnose <what goes wrong>` (track down a bug), `/odin:research <your question>` (understand the code first), and `/odin:wayfinder` (optional for a larger multi-phase effort).
     - `"empty"`: `/odin:discover <your idea>` (first feature), and `/odin:wayfinder` (optional once you have a larger multi-phase goal).
     - Add one optional line: "Want Odin to step through a feature branch until you need to decide? Run `odin run` (optional)."
   - **Good to know:**
     - Nothing outward (push, pull request, GitHub issues) happens without your yes.
     - `odin board` shows what is done, in progress, and left.
     - Settings live in `.odin/config.json`; every option is listed at `https://github.com/TheMastermindPT/odin/blob/main/docs/reference.md#settings`, and your editor suggests them as you type (the file points to `config.schema.json`).
     - Include `data.note` (zero lock-in: no build step or runtime dependency; uninstall the plugin and delete `.odin/` to remove).
     - Guide and full reference: `https://github.com/TheMastermindPT/odin` and `https://github.com/TheMastermindPT/odin/blob/main/docs/reference.md`.

## Outside Claude Code

Outside Claude Code, run `odin` from the plugin's `bin/` folder. On Windows, `bin/odin.cmd` works from PowerShell and cmd once that folder is on PATH.
