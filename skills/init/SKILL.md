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

## Steps

1. Run `odin init`. It is a dry run: it writes nothing.
2. Show the developer every diff in `data.changes`, one file at a time, with its `path` and `action`. Show every line of `diagnostics` too: a test whose runner Odin cannot tell is listed there, to settle in step 5. When every `action` is `none`, say so, and still ask the profile in step 3: the developer may be switching to team.
3. Ask solo or team with one `ask_user_question`, one option per profile, each explained in one line:
   - **Solo**: ignores `.odin/` for this clone only, through `.git/info/exclude`. Teammates see nothing.
   - **Team**: ignores `.odin/` in `.gitignore` but keeps `.odin/config.json`, `.odin/config.schema.json`, the standing decisions under `.odin/decisions/`, the ratchet baselines in `.odin/ratchets.json`, the ratchet rules under `.odin/rules/` and the Defect Memory lessons under `.odin/lessons/`, so the team shares one config, one set of decisions, one set of ratchets and rules, and one Defect Memory.

   The first dry run used solo. When the developer picks team, run `odin init --profile team` and show its diffs before going on. When the chosen profile's dry run shows every `action` as `none`, say Odin is already set up that way and skip to step 5.
4. Ask before writing. Only after the developer says yes, run `odin init --profile <profile> --write`. On no, stop: nothing was written. After the write, show the `changes` it reports. They are the diffs the developer saw.
5. For a test whose runner Odin cannot tell, you may add the `runners` entry its diagnostic names to `.odin/config.json`. Show the exact JSON first, and edit only after the developer says yes. Then rerun `odin init` to check the config.
6. Show `data.next` and `data.note` as they are.

## Outside Claude Code

Outside Claude Code, run `odin` from the plugin's `bin/` folder. On Windows, `bin/odin.cmd` works from PowerShell and cmd once that folder is on PATH.
