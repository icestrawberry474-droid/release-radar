# Release Radar

Release Radar is a read-only Jira release-readiness Rovo agent. It reviews Jira issues in a project and exact fix version, then reports risks with issue keys, owners, evidence, and suggested next actions.

## Try it in Jira

1. Open the Release Radar installation link provided with the submission.
2. Sign in to an Atlassian site where you are a site administrator, choose the Jira site, and install the app. If Atlassian says it is already installed on that site, open Jira and continue to Rovo Chat.
3. In Jira, open **Rovo Chat** (or **Ask Rovo**) and select **Release Radar**.
4. Ask a question using a real Jira project key and the exact fix version name, for example: `Check release readiness for project RRT and version 1.0.0`.

The example values above work only in a Jira site that has project `RRT`, a fix version named `1.0.0`, and issues assigned to that version. On another site, use that site's own project key and fix version. If no matching issues appear, verify both values and that the issues have the selected fix version.

## What it reports

- Unfinished issues explicitly labeled `blocker` or `blocked`.
- Unfinished issues with Jira priority `Highest` or `Critical`, reported separately from blockers.
- Issues still in progress, active issues without an assignee, and active issues not updated for at least 14 days.
- Issue keys, summaries, owners, Jira-backed facts, algorithmic inferences, and suggested follow-up actions.
- A transparent readiness score that starts at 100 and subtracts 35, 20, 10, or 5 points for each critical, high, medium, or low risk category found.

The score and risk interpretations are triage heuristics, not delivery predictions. Confirm them with the release team. The Jira query reads at most 50 matching issues; when that limit is reached, the report warns that coverage may be partial. The app does not create or change Jira issues.

## Privacy and permissions

Release Radar reads Jira work, issue, and project data as the current user. It does not call an external AI API. Rovo Chat provides the agent experience. The app uses read-only Jira access and does not store a separate copy of Jira issues.

Privacy notice: https://gist.github.com/icestrawberry474-droid/cecb9906a012060d74331238bf73bd5d

## Development

This is an Atlassian Forge app with a `rovo:agent` module and a Jira-reading action. The production version is deployed and shared through an installation link. Use the Forge Developer Console's **Distribution** page to obtain the current link; signed links should be copied in full and should not be manually edited.

For local development, install the dependencies and use Forge CLI from this project folder:

```bash
npm install
forge lint
forge deploy -e development
```

Use `forge install --upgrade` only when installing or updating the development app on a Jira site you administer. Do not deploy development changes to production unless you intend to publish those changes to the shared judge version.
