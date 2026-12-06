// Stuck Radar — Rovo agent actions (also exposed as MCP tools).
//
// Four reusable GET actions, all read-only, all calling the same deterministic
// scoring engine the UI uses. Rovo writes the prose; these actions return the
// facts. Every handler returns { error } instead of throwing, so the agent can
// tell the user what went wrong in plain language.

import { fetchStuckIssues, fetchIssueAnalysis } from './jira.js';
import { buildDigest } from './digest-content.js';
import { getGraphContextForIssue } from './teamwork-graph.js';
import { getSettings } from './settings.js';

function requiredKey(payload, field) {
  const value = String((payload && payload[field]) || '').trim().toUpperCase();
  return value || null;
}

function serializeRow({ issue, result }) {
  return {
    key: issue.key,
    summary: issue.summary,
    status: issue.status,
    score: result.score,
    severity: result.severity,
    assignee: issue.assignee ? issue.assignee.displayName : 'Unassigned',
    updated: issue.updated,
    daysStale: result.daysStale,
    reasons: result.reasons.map((r) => r.text),
    nextStep: result.nextStep,
  };
}

export async function listStuckIssues(payload) {
  try {
    const projectKey = requiredKey(payload, 'projectKey');
    if (!projectKey) return { error: 'Give me a project key, for example PROJ.' };
    const max = Math.min(25, Math.max(1, parseInt(payload && payload.maxResults, 10) || 10));
    const settings = await getSettings();
    const ranked = await fetchStuckIssues(projectKey, settings);
    return {
      projectKey,
      stuckCount: ranked.length,
      minScore: settings.minScore,
      issues: ranked.slice(0, max).map(serializeRow),
    };
  } catch (e) {
    return { error: `Could not list stuck issues: ${String((e && e.message) || e)}` };
  }
}

export async function explainIssue(payload) {
  try {
    const issueKey = requiredKey(payload, 'issueKey');
    if (!issueKey) return { error: 'Give me an issue key, for example PROJ-123.' };
    const settings = await getSettings();
    const { issue, result } = await fetchIssueAnalysis(issueKey, settings);
    const cloudId = (payload && payload.context && payload.context.cloudId) || null;
    const graph = await getGraphContextForIssue({
      issueId: issue.id,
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
        reporter: issue.reporter,
        updated: issue.updated,
        duedate: issue.duedate,
      },
      score: result.score,
      severity: result.severity,
      breakdown: result.breakdown,
      reasons: result.reasons.map((r) => r.text),
      blockers: issue.blockers,
      blocks: issue.blocks,
      linkedConfluencePages: issue.linkedPages,
      graphContext: graph,
      nextStep: result.nextStep,
    };
  } catch (e) {
    return { error: `Could not explain that issue: ${String((e && e.message) || e)}` };
  }
}

export async function suggestNextStep(payload) {
  try {
    const issueKey = requiredKey(payload, 'issueKey');
    if (!issueKey) return { error: 'Give me an issue key, for example PROJ-123.' };
    const settings = await getSettings();
    const { issue, result } = await fetchIssueAnalysis(issueKey, settings);
    return {
      issueKey: issue.key,
      summary: issue.summary,
      score: result.score,
      severity: result.severity,
      reasons: result.reasons.map((r) => r.text),
      nextStep: result.nextStep,
      note: 'This is a suggested comment text. It has not been posted — the Stuck Radar issue panel can post it in one click.',
    };
  } catch (e) {
    return { error: `Could not suggest a next step: ${String((e && e.message) || e)}` };
  }
}

export async function generateDigest(payload) {
  try {
    const projectKey = requiredKey(payload, 'projectKey');
    if (!projectKey) return { error: 'Give me a project key, for example PROJ.' };
    const settings = await getSettings();
    const ranked = await fetchStuckIssues(projectKey, settings);
    const digest = buildDigest({
      projectKey,
      generatedAt: new Date().toISOString(),
      ranked,
      minScore: settings.minScore,
    });
    return {
      projectKey,
      stuckCount: ranked.length,
      digestText: digest.text,
      note: 'Draft only — this action does not create a Confluence page. The Stuck Radar dashboard or the weekly scheduled trigger publishes the digest page.',
    };
  } catch (e) {
    return { error: `Could not draft the digest: ${String((e && e.message) || e)}` };
  }
}
