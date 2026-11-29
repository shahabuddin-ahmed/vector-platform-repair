# Vector platform repair sample

## Start
1. Extract the starter ZIP to a new working folder.
2. Use Node.js 24 or later. Run `node test/smoke.mjs` from the extracted folder.
3. Read `contract.json`, `INCIDENTS.md` and the assessment PDF. The green smoke test is deliberately incomplete.
4. Copy `fixtures/legacy.sqlite` before testing. Run `node src/cli.mjs path/to/test.sqlite` and pass one JSON command on stdin; examples are in `contract.json`.
5. Keep the supplied baseline. You may initialize Git in the extracted folder and commit it, or restore the supplied history into a new folder with `git clone baseline.bundle work`.

## Deliver
Repair the existing system and add regression tests. Preserve its CLI contract, durable financial state and smoke assertions. Record a brief diagnosis, reproduced failure and evidence for the repair. Do not manufacture intermediate steps.
Reply to the assessment email with a source ZIP or repository link, Git history or bundle, run/test commands, actual results and a concise decision note. If using AI, include a shared link to the task conversation or execution. See the PDF for the submission deadline and short follow-up.
