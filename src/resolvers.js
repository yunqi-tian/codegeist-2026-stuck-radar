// Stuck Radar — UI resolvers (called from the dashboard, issue panel, and
// Confluence surfaces via Forge Bridge `invoke`). All reads run as the user,
// so every row is permission-filtered for the person looking at it.

import Resolver from '@forge/resolver';
import { fetchStuckIssues, fetchIssueAnalysis, postComment, listProjects } from './jira.js';
import { listSpaces } from './confluence.js';
import { getGraphContextForIssue } from './teamwork-graph.js';
import { getSettings, saveSettings, getLastDigest } from './settings.js';
import { generateDigestForProject } from './digest.js';

const resolver = new Resolver();

function serializeRow({ issue, result }) {
  return {
    key: issue.key,
    summary: issue.summary,
    status: issue.status,
    issueType: issue.issueType,
    priority: issue.priority,
    assignee: issue.assignee ? issue.assignee.displayName : 'Unassigned',
    updated: issue.updated,
    score: result.score,
    severity: result.severity,
    daysStale: result.daysStale,
    daysOverdue: result.daysOverdue,
    reasons: result.reasons.map((r) => r.text),
    flags: result.flags,
    nextStep: result.nextStep,
  };
}

resolver.define('getDashboardData', async ({ payload }) => {
  const projectKey = String((payload && payload.projectKey) || '').trim().toUpperCase();
  const settings = await getSettings();
  const projects = await listProjects();
  if (!projectKey) {
    return { projectKey: null, projects, settings, ranked: [], counts: { total: 0, critical: 0, stuck: 0, atRisk: 0 } };
  }
  const ranked = await fetchStuckIssues(projectKey, settings);
  return {
    projectKey,
    projects,
    settings,
    ranked: ranked.map(serializeRow),
    counts: {
      total: ranked.length,
      critical: ranked.filter(({ result }) => result.severity === 'Critical').length,
      stuck: ranked.filter(({ result }) => result.severity === 'Stuck').length,
      atRisk: ranked.filter(({ result }) => result.severity === 'At risk').length,
    },
    generatedAt: new Date().toISOString(),
  };
});

resolver.define('getIssuePanelData', async ({ payload, context }) => {
  const issueKey = String((payload && payload.issueKey) || '').trim().toUpperCase();
  if (!issueKey) return { error: 'No issue key was provided.' };
  const settings = await getSettings();
  const { issue, result } = await fetchIssueAnalysis(issueKey, settings);
  const cloudId = (payload && payload.cloudId) || (context && context.cloudId) || null;
  const issueId = (payload && payload.issueId) || issue.id;
  const graph = await getGraphContextForIssue({
    issueId,
    cloudId,
    assigneeAccountId: issue.assignee ? issue.assignee.accountId : null,
  });
  return {
    issue: {
      key: issue.key,
      summary: issue.summary,
      status: issue.status,
      issueType: issue.issueType,
      priority: issue.priority,
      assignee: issue.assignee ? issue.assignee.displayName : 'Unassigned',
      assigneeActive: issue.assignee ? issue.assignee.active : null,
      reporter: issue.reporter,
      updated: issue.updated,
      created: issue.created,
      duedate: issue.duedate,
      lastCommentAt: issue.lastCommentAt,
      lastCommentAuthor: issue.lastCommentAuthor,
    },
    score: result.score,
    severity: result.severity,
    breakdown: result.breakdown,
    reasons: result.reasons.map((r) => r.text),
    flags: result.flags,
    daysStale: result.daysStale,
    daysOverdue: result.daysOverdue,
    blockers: issue.blockers,
    blockedByResolved: issue.blockedByResolved,
    blocks: issue.blocks,
    linkedConfluencePages: issue.linkedPages,
    graphContext: graph,
    nextStep: result.nextStep,
  };
});

resolver.define('postNextStepComment', async ({ payload }) => {
  const issueKey = String((payload && payload.issueKey) || '').trim().toUpperCase();
  if (!issueKey) return { error: 'No issue key was provided.' };
  const settings = await getSettings();
  const { result } = await fetchIssueAnalysis(issueKey, settings);
  const comment = await postComment(issueKey, result.nextStep);
  return { ok: true, issueKey, text: result.nextStep, commentId: comment.id };
});

resolver.define('getSettings', async () => {
  const settings = await getSettings();
  const spaces = await listSpaces();
  const lastDigest = await getLastDigest();
  return { settings, spaces, lastDigest };
});

resolver.define('saveSettings', async ({ payload }) => {
  const saved = await saveSettings({
    projectKeys: payload && payload.projectKeys,
    spaceKey: payload && payload.spaceKey,
    minScore: payload && payload.minScore,
    staleDaysMin: payload && payload.staleDaysMin,
    staleDaysFull: payload && payload.staleDaysFull,
  });
  return { settings: saved };
});

resolver.define('generateDigestNow', async ({ payload }) => {
  const settings = await getSettings();
  const projectKey = String((payload && payload.projectKey) || '').trim().toUpperCase();
  const spaceKey = String((payload && payload.spaceKey) || settings.spaceKey || '').trim().toUpperCase();
  if (!projectKey) return { error: 'Pick a project first.' };
  if (!spaceKey) return { error: 'Set a Confluence space key in settings first.' };
  const result = await generateDigestForProject(projectKey, spaceKey, settings);
  return { ok: true, ...result };
});

resolver.define('getDigestPreview', async () => {
  const settings = await getSettings();
  const lastDigest = await getLastDigest();
  const projectKey = settings.projectKeys && settings.projectKeys[0];
  if (!projectKey) {
    return { configured: false, settings, lastDigest, ranked: [] };
  }
  const ranked = await fetchStuckIssues(projectKey, settings);
  return { configured: true, projectKey, settings, lastDigest, ranked: ranked.slice(0, 10).map(serializeRow) };
});

export const handler = resolver.getDefinitions();
