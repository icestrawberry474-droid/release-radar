import jiraApi, { route } from '@forge/api';

// Types for our release readiness analysis
interface JiraIssue {
  key: string;
  summary: string;
  status: { name: string; statusCategory?: { key: string } };
  issuetype: { name: string; iconUrl?: string };
  assignee?: { displayName: string };
  priority?: { name: string; iconUrl?: string };
  labels?: string[];
  updated: string;
  created: string;
}

interface ReleaseRisk {
  category: 'blocker' | 'priority' | 'scope' | 'quality' | 'owner';
  severity: 'critical' | 'high' | 'medium' | 'low';
  title: string;
  description: string;
  issues: Array<{ key: string; summary: string; owner?: string }>;
  whyItMatters: string;
  suggestedAction: string;
  // Distinguish facts from inferences
  facts: string[];
  inferences: string[];
}

interface ReadinessReport {
  releaseVersion: string;
  projectKey: string;
  generatedAt: string;
  totalIssues: number;
  issueLimitReached: boolean;
  readinessScore: number;
  readinessLabel: 'On track' | 'Needs attention' | 'At risk';
  issuesByStatus: Record<string, number>;
  risks: ReleaseRisk[];
  summary: {
    criticalRisks: number;
    highRisks: number;
    mediumRisks: number;
    lowRisks: number;
  };
  // Clear disclaimer
  disclaimer: string;
}

// A Rovo action receives the input fields declared in manifest.yml as its payload.
export async function handler(payload: { projectKey?: unknown; version?: unknown }): Promise<string> {
  try {
    const projectKey = typeof payload.projectKey === 'string' ? payload.projectKey.trim().toUpperCase() : '';
    const version = typeof payload.version === 'string' ? payload.version.trim() : '';
    if (!/^[A-Z][A-Z0-9_]{1,9}$/.test(projectKey) || !version || version.length > 100) {
      return 'Please provide a valid Jira project key and the exact release version name.';
    }

    // Fetch issues for the release
    const issues = await fetchReleaseIssues(projectKey, version);

    if (issues.length === 0) {
      return `No issues found for version "${version}" in project ${projectKey}. Please verify the project key and exact Jira fix version name.`;
    }

    // Analyze and generate report
    const report = analyzeReleaseReadiness(issues, version, projectKey);

    // Format response for Rovo
    return formatReportForRovo(report);
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unknown Jira error';
    console.error('Release Radar request failed:', message);
    return `I couldn't read this release from Jira (${message}). Please check the Jira project key, version, and app permissions.`;
  }
}

// Fetch issues assigned to a specific fix version
async function fetchReleaseIssues(projectKey: string, version: string): Promise<JiraIssue[]> {
  const safeVersion = version.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/[\r\n]/g, ' ');
  const jql = `project = ${projectKey} AND fixVersion = "${safeVersion}" ORDER BY priority DESC, updated DESC`;

  const response = await jiraApi.asUser().requestJira(route`/rest/api/3/search/jql`, {
    method: 'POST',
    headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
    body: JSON.stringify({
      jql,
      maxResults: 50,
      fields: ['summary', 'status', 'issuetype', 'assignee', 'priority', 'labels', 'updated', 'created'],
    }),
  });

  if (!response.ok) {
    throw new Error(`Jira API error: ${response.status} ${response.statusText}`);
  }

  const data = await response.json();
  const rawIssues: Array<{ key?: unknown; fields?: Partial<Omit<JiraIssue, 'key'>> }> = data.issues || [];
  return rawIssues.slice(0, 50).flatMap((issue): JiraIssue[] => {
    if (typeof issue.key !== 'string' || !issue.fields) return [];
    const fields = issue.fields;
    return [{
      key: issue.key,
      summary: typeof fields.summary === 'string' ? fields.summary : 'Untitled issue',
      status: fields.status ?? { name: 'Unknown' },
      issuetype: fields.issuetype ?? { name: 'Unknown' },
      assignee: fields.assignee,
      priority: fields.priority,
      labels: fields.labels ?? [],
      updated: fields.updated ?? new Date().toISOString(),
      created: fields.created ?? new Date().toISOString(),
    }];
  });
}

// Analyze issues and generate readiness report
function analyzeReleaseReadiness(issues: JiraIssue[], version: string, projectKey: string): ReadinessReport {
  const risks: ReleaseRisk[] = [];

  // Categorize issues by status
  const issuesByStatus: Record<string, number> = {};
  issues.forEach(issue => {
    const statusName = issue.status.name;
    issuesByStatus[statusName] = (issuesByStatus[statusName] || 0) + 1;
  });

  // Only Jira's explicit blocker labels qualify as blockers. High priority is
  // reported separately below so the app does not overstate Jira's evidence.
  const blockers = issues.filter(i =>
    i.labels?.some(l => ['blocker', 'blocked'].includes(l.toLowerCase())) &&
    i.status.statusCategory?.key !== 'done'
  );
  if (blockers.length > 0) {
    risks.push({
      category: 'blocker',
      severity: 'critical',
      title: `${blockers.length} Unresolved Blocker(s)`,
      description: 'Unfinished issues explicitly marked with a blocker or blocked label in Jira.',
      issues: blockers.map(i => ({ key: i.key, summary: i.summary, owner: i.assignee?.displayName })),
      whyItMatters: 'An explicitly marked blocker may prevent dependent work from progressing and can put the release at risk.',
      suggestedAction: 'Escalate blockers immediately. Assign owners, clarify dependencies, and define resolution timeline.',
      facts: [
        `${blockers.length} unfinished issues have a blocker or blocked label`,
        `Statuses: ${blockers.map(i => i.status.name).join(', ')}`,
      ],
      inferences: [
        'These issues likely block the release',
        'Dependent issues cannot be completed until blockers resolve',
      ],
    });
  }

  // Risk 2: Highest-priority unfinished work is urgent, but is not necessarily
  // a dependency blocker. Keep that distinction explicit in the report.
  const highPriority = issues.filter(i =>
    ['Highest', 'Critical'].includes(i.priority?.name ?? '') &&
    i.status.statusCategory?.key !== 'done' &&
    !i.labels?.some(l => ['blocker', 'blocked'].includes(l.toLowerCase()))
  );
  if (highPriority.length > 0) {
    risks.push({
      category: 'priority',
      severity: 'high',
      title: `${highPriority.length} Unfinished Highest-Priority Issue(s)`,
      description: 'Issues marked Highest or Critical in Jira that are not done. High priority alone does not prove a dependency blocker.',
      issues: highPriority.map(i => ({ key: i.key, summary: i.summary, owner: i.assignee?.displayName })),
      whyItMatters: 'The team has marked these issues as urgent; leaving them unfinished may delay or reduce release scope.',
      suggestedAction: 'Confirm the release impact and owner, then agree on a resolution date or a documented scope decision.',
      facts: highPriority.flatMap(i => [
        `${i.key} has Jira priority ${i.priority?.name ?? 'Unknown'}`,
        `${i.key} is currently ${i.status.name}`,
      ]),
      inferences: [
        'The issue may affect release timing or scope; confirm this with its owner.',
      ],
    });
  }

  // Risk 3: In-Progress Work (High/Medium)
  const inProgress = issues.filter(i =>
    i.status.statusCategory?.key === 'indeterminate' || i.status.name.toLowerCase().includes('progress')
  );
  if (inProgress.length > 0) {
    risks.push({
      category: 'scope',
      severity: inProgress.length > 5 ? 'high' : 'medium',
      title: `${inProgress.length} Issue(s) Still In Progress`,
      description: 'Issues actively being worked on but not yet complete.',
      issues: inProgress.map(i => ({ key: i.key, summary: i.summary, owner: i.assignee?.displayName })),
      whyItMatters: 'In-progress work at release cutoff may not complete in time. Each incomplete issue is scope risk.',
      suggestedAction: 'Review each in-progress issue with owners. Confirm completion dates or move to next release.',
      facts: [
        `${inProgress.length} issues have an in-progress status category or status name`,
        `Assignees: ${[...new Set(inProgress.map(i => i.assignee?.displayName).filter(Boolean))].join(', ') || 'Unassigned'}`,
      ],
      inferences: [
        'Some may not complete before release cutoff',
        'Owners may need support or scope reduction',
      ],
    });
  }

  // Risk 4: Unassigned Issues (Medium)
  const unassigned = issues.filter(i => !i.assignee && i.status.statusCategory?.key !== 'done');
  if (unassigned.length > 0) {
    risks.push({
      category: 'owner',
      severity: 'medium',
      title: `${unassigned.length} Unassigned Issue(s)`,
      description: 'Active issues without an assigned owner.',
      issues: unassigned.map(i => ({ key: i.key, summary: i.summary, owner: 'Unassigned' })),
      whyItMatters: 'Unassigned issues have no accountable owner. They often fall through cracks and miss deadlines.',
      suggestedAction: 'Assign owners immediately. If no owner available, move to backlog or next release.',
      facts: [
        `${unassigned.length} issues lack an assignee`,
        `Statuses: ${[...new Set(unassigned.map(i => i.status.name))].join(', ')}`,
      ],
      inferences: [
        'No clear accountability for these issues',
        'Likely to be overlooked without intervention',
      ],
    });
  }

  // Risk 5: Stale Issues (Medium/Low)
  const staleThreshold = new Date(Date.now() - 14 * 24 * 60 * 60 * 1000); // 14 days
  const stale = issues.filter(i => {
    if (i.status.statusCategory?.key === 'done') return false;
    const updated = new Date(i.updated);
    return updated < staleThreshold;
  });
  if (stale.length > 0) {
    risks.push({
      category: 'quality',
      severity: stale.length > 3 ? 'medium' : 'low',
      title: `${stale.length} Stale Issue(s) (No Updates in 14+ Days)`,
      description: 'Active issues with no updates for two weeks or more.',
      issues: stale.map(i => ({ key: i.key, summary: i.summary, owner: i.assignee?.displayName })),
      whyItMatters: 'Stale issues indicate stalled work. They may be blocked, deprioritized, or forgotten.',
      suggestedAction: 'Review stale issues with owners. Re-prioritize, unblock, or close if no longer relevant.',
      facts: [
        `${stale.length} issues not updated since ${staleThreshold.toISOString().split('T')[0]}`,
        `Oldest: ${stale.reduce((oldest, i) => new Date(i.updated) < new Date(oldest.updated) ? i : oldest)?.updated || 'N/A'}`,
      ],
      inferences: [
        'Work may be stalled or deprioritized',
        'Owners may need help or clarification',
      ],
    });
  }

  // Calculate summary
  const summary = {
    criticalRisks: risks.filter(r => r.severity === 'critical').length,
    highRisks: risks.filter(r => r.severity === 'high').length,
    mediumRisks: risks.filter(r => r.severity === 'medium').length,
    lowRisks: risks.filter(r => r.severity === 'low').length,
  };

  // A transparent, repeatable heuristic: score starts at 100 and subtracts
  // 35/20/10/5 points per critical/high/medium/low risk category.
  const readinessScore = Math.max(0, 100 - (
    summary.criticalRisks * 35 + summary.highRisks * 20 +
    summary.mediumRisks * 10 + summary.lowRisks * 5
  ));
  const readinessLabel: ReadinessReport['readinessLabel'] = readinessScore < 65
    ? 'At risk'
    : readinessScore < 85 ? 'Needs attention' : 'On track';

  return {
    releaseVersion: version,
    projectKey,
    generatedAt: new Date().toISOString(),
    totalIssues: issues.length,
    issueLimitReached: issues.length === 50,
    readinessScore,
    readinessLabel,
    issuesByStatus,
    risks,
    summary,
    disclaimer: 'This report is based on Jira data at the time of analysis. Risk classifications are automated heuristics - verify with your team. Facts are derived directly from Jira fields; inferences are algorithmic suggestions.',
  };
}

// Format report for Rovo chat response
function formatReportForRovo(report: ReadinessReport): string {
  let text = `## 📊 Release Radar: ${report.releaseVersion} (${report.projectKey})\n\n`;
  text += `*Generated: ${new Date(report.generatedAt).toLocaleString()}*\n\n`;

  // Summary
  text += `### Summary\n`;
  text += `- **Readiness:** ${report.readinessLabel} — **${report.readinessScore}/100** (heuristic, see risks below)\n`;
  text += `- **Total Issues:** ${report.totalIssues}\n`;
  if (report.issueLimitReached) {
    text += `- **Coverage note:** The query limit of 50 issues was reached; this may be a partial report.\n`;
  }
  text += `- **Critical Risks:** ${report.summary.criticalRisks}\n`;
  text += `- **High Risks:** ${report.summary.highRisks}\n`;
  text += `- **Medium Risks:** ${report.summary.mediumRisks}\n`;
  text += `- **Low Risks:** ${report.summary.lowRisks}\n\n`;

  // Issues by status
  text += `### Issues by Status\n`;
  Object.entries(report.issuesByStatus).forEach(([status, count]) => {
    text += `- ${status}: ${count}\n`;
  });
  text += `\n`;

  // Risks
  if (report.risks.length === 0) {
    text += `✅ **No significant risks detected.** All issues appear to be on track.\n\n`;
  } else {
    text += `### Risks Identified\n\n`;
    report.risks.forEach((risk, index) => {
      const severityEmoji = {
        critical: '🔴',
        high: '🟠',
        medium: '🟡',
        low: '🟢',
      }[risk.severity];

      text += `#### ${index + 1}. ${severityEmoji} ${risk.title} (${risk.severity.toUpperCase()})\n`;
      text += `${risk.description}\n\n`;

      text += `**Issues:**\n`;
      risk.issues.forEach(issue => {
        text += `- **${issue.key}**: ${issue.summary}${issue.owner ? ` (Owner: ${issue.owner})` : ' (Unassigned)'}\n`;
      });
      text += `\n`;

      text += `**Why it matters:** ${risk.whyItMatters}\n\n`;
      text += `**Suggested action:** ${risk.suggestedAction}\n\n`;

      // Distinguish facts from inferences
      text += `**Facts (from Jira):**\n`;
      risk.facts.forEach(fact => text += `- ${fact}\n`);
      text += `\n`;

      text += `**Inferences (algorithmic):**\n`;
      risk.inferences.forEach(inf => text += `- ${inf}\n`);
      text += `\n---\n\n`;
    });
  }

  text += `\n**Score method:** Starts at 100; subtracts 35 per critical, 20 per high, 10 per medium, and 5 per low risk category. It is a transparent triage heuristic, not a delivery prediction.\n\n${report.disclaimer}\n`;

  return text;
}
