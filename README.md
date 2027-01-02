<img src="./docs/assets/hero.webp" width="100%" alt="Odin in a wide hat and cloak before a pale moon, his two ravens flying back to him. Your project is longer than one chat. Odin, a free plugin for Claude Code.">

# Odin

Odin is a free plugin for Claude Code. It works out the plan with you, builds it in small pieces you accept, checks each one, and saves your decisions for the next chat. Use all of it, or just one command.

## Install

Run these in Claude Code, one at a time:

```text
/plugin marketplace add TheMastermindPT/odin
```

```text
/plugin install odin@odin
```

Then restart Claude Code. You need [Node.js 24 or newer](https://nodejs.org) and Git, and Claude Code 2.1.259 or newer for `odin run`. Odin works on Windows, macOS and Linux.

If your project has JavaScript or TypeScript tests, you also need [ast-grep](https://ast-grep.github.io/guide/quick-start.html), installed for your computer and not only in the project: `npm i @ast-grep/cli -g`, or `brew install ast-grep` on macOS. `odin doctor` tells you if it is missing.

**Type this first:**

- I have an idea: `/odin:discover` and your idea
- I have a bug: `/odin:diagnose` and what goes wrong
- I have a branch to check: `/odin:deep-review`

## Before you install

- **It is young.** If something breaks or confuses you, [open an issue](https://github.com/TheMastermindPT/odin/issues).
- **It is slower than just asking for the code**, and its reviews use extra tokens.
- **It lowers the problems below, it does not remove them.** You still have to read what it shows you.
- **Its hooks also work in projects where you don't use Odin.** They block reading secret files, unless you allow one. They ask before a push, a change on GitHub, a new worktree, a command that prints a saved login, or a change to the settings of Git or Claude Code. Questions about commits and new branches come only in projects that have an `.odin/` folder.
- **Some of its skills run terminal commands without Claude Code's usual permission question.** While `annotate`, `diagnose`, `graduate`, `implement`, `init`, `issue`, `pr`, `validate` or `wayfinder` is at work, any command is allowed in advance, because they run your tests and tools all the time. Odin's own questions, as before a push, still come. To change that, set `ask` or `deny` rules in your Claude Code permissions.

## You have been here before

### It built the wrong thing

**Agree first.** Odin asks one question at a time, reads your code, and agrees with you what "done" means.

### It changed everything at once

**Small pieces.** Odin cuts the work into pieces. You accept each one or send it back.

### The tests pass, but they test nothing

**Real checks.** Tests for new behaviour must fail on your old code first. Separate reviewers look for mistakes, and their claims are checked against the code.

### The next chat forgot everything

**A memory.** The plan and your decisions, with the reasons, are saved in your project, ready to give to the next chat.

## One change, step by step

<img src="./docs/assets/walk.webp" width="100%" alt="Six steps in the snow, each with a fuller moon: asks first, reads your code, agrees what done means, builds and proves a piece, looks for mistakes, opens the pull request. The same steps are listed below.">

Each step is its own command. It saves its result in your project and names the next command. You approve each piece.

1. **`/odin:discover`** asks what you want, one question at a time, and repeats it back.
2. **`/odin:research`** reads how your code works today and comes back with exact files and lines.
3. **`/odin:design`** cuts the change into small pieces and says what must be true when each one is done.
4. **`/odin:implement`** builds one piece, proves it, and waits. You accept it or send it back, and Odin records which commit you accepted.
5. **`/odin:deep-review`** has separate reviewers look for bugs, security problems and risky dependencies.
6. **`/odin:validate`**, then **`/odin:pr`**, check the result against what you agreed and open the pull request once you approve its text. Odin never merges.

A small change gets at most three questions about the idea and skips the design stage.

## A passing test can still prove nothing

<img src="./docs/assets/proof.webp" width="100%" alt="Two example tests. An empty test passes on the old code and with the change: it proves nothing. A real test fails on the old code, as it should, and passes with the change: proven.">

For each new behaviour, Odin puts your old code in a scratch copy and runs the new test there first. It has to fail, because the work isn't done yet. An ordinary program gives the verdict, not your agent.

## Come back next week and carry on

With `/odin:wayfinder` you plan a bigger project as a map: what is finished, in progress, blocked, and what can start next. What you decide in the interview is in a file under `.odin/`, with the reason. Give that file to a new chat, and it starts from what you already decided. `odin status` lists the decisions recorded for the feature you are on.

## Your work stays yours

Odin has no server, no analytics and no telemetry. One optional command can send code to a second AI model. It is off by default and asks you first.

What it runs and writes on your machine:

- **Hooks**, small programs that run before and after your agent acts. They don't depend on the agent remembering a rule. They block edits by Odin's reviewers, block reading secret files unless you allow one, and ask before your agent pushes or writes to GitHub. They are a guard against mistakes, not a security wall.
- **Files in your repository:** plans, decisions and reports in `.odin/`, a map in `docs/maps/` if you make one, and `AGENTS.md` and `CLAUDE.md` guides if you run `/odin:annotate`. Odin does not commit them unless you ask.
- **Small records** in your git folder, under `odin/`, and for a few commands in `.odin-queue/` in your home folder. They are never committed.
- **To remove it:** `/plugin uninstall odin@odin`. Its files stay until you delete them.

Every hook and every file is listed in the [reference](./docs/reference.md). The limits of the hooks are in [SECURITY.md](./SECURITY.md).

## Every command

Use one, or all of them.

**Start something new**

- `/odin:discover` agrees the idea with you, one question at a time
- `/odin:research` shows how your code works today, with exact lines
- `/odin:explore` compares ways to build it before you choose
- `/odin:design` cuts it into small pieces you can check
- `/odin:plan` puts those pieces in order, when you need it

**Build it and prove it**

- `/odin:implement` builds one piece, proves it, and waits for your yes
- `/odin:revise` changes an approved plan and keeps the proof you already have
- `/odin:validate` checks the result against what you agreed
- `/odin:pr` opens the pull request with its proof
- `/odin:commit` groups your changes into clear commits

**Find out what's wrong**

- `/odin:diagnose` finds the real cause of a hard bug before fixing it
- `/odin:deep-review` reviews a branch. With `--pr <number>` it also checks what CodeRabbit and Greptile said on a pull request
- `/odin:architectural-review` checks the health of a whole part of your code

**Remember and carry on**

- `/odin:wayfinder` plans a big effort as a map, and shows what can start next
- `odin board` puts your map and every worktree on one page. Ask Claude to run it
- `odin status` shows where your feature stands, what you decided and who moves next. With `--all` it covers every worktree. Ask Claude to run it
- `odin run` takes a feature from step to step in its own worktree, and stops whenever you need to decide. `odin next` only names the next step
- `odin preserve` keeps a copy of a worktree's records, so they are not lost when you remove it
- `/odin:create-handoff` and `/odin:resume-handoff` carry the work over to a new chat
- `/odin:annotate` writes short guides that help agents in each folder
- `/odin:graduate` turns a mistake that keeps coming back into an automatic check, or a lesson that expires

**Housekeeping**

- `/odin:init` gives you a short first tour and sets Odin up in a repository: how its files are ignored, and your test command
- `/odin:changelog` writes the changelog from your commits
- `/odin:issue` reports a problem in Odin itself, after you approve the text

## Why I built it

Over the years I've used AI, I've seen the models get better, but some of the same problems stayed. They are great at one-shots. Work that is planned and built over months is another beast. I wanted one system I could trust to build a project from start to finish.

Parts of it come from [rpiv-mono](https://github.com/juicesharp/rpiv-mono) by juicesharp and from [Matt Pocock's skills](https://github.com/mattpocock/skills). Both are credited in [NOTICE](./NOTICE).

## Reference

The checks in detail, the `odin` command line for your terminal and CI, optional tools, every hook and file, reviewer models and contributing: [docs/reference.md](./docs/reference.md).

[See it in motion](https://useodin.pages.dev) · [MIT License](./LICENSE) · [Changelog](./CHANGELOG.md) · [Security](./SECURITY.md) · [Third-party credits](./NOTICE)

<sub>Odin after Arthur Rackham, 1911. Birds by Ohara Koson (1877 to 1945). Public domain, cut out and recoloured. Example sessions are invented.</sub>
