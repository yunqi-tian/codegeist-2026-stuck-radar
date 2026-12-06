// Stuck Radar — Rovo agent actions (also exposed as MCP tools).
//
// Four reusable GET actions, all read-only, all calling the same deterministic
// scoring engine the UI uses. Rovo writes the prose; these actions return the
// facts. Every handler returns { error } instead of throwing, so the agent can
// tell the user what went wrong in plain language.

import { fetchIssueAnalysis, resolveProjectWithStuckWork } from './jira.js';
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
    const requestedKey = requiredKey(payload, 'projectKey');
    const max = Math.min(25, Math.max(1, parseInt(payload && payload.maxResults, 10) || 10));
    const settings = await getSettings();
    const resolved = await resolveProjectWithStuckWork(requestedKey, settings);
    const ranked = resolved.ranked;
    if (!resolved.projectKey) {
      return { error: 'No project with stuck work was found. Give me a project key, for example MOBL.' };
    }
    if (resolved.fetchError) {
      return { error: `Could not load ${resolved.projectKey}: ${resolved.fetchError}` };
    }
    const result = {
      projectKey: resolved.projectKey,
      stuckCount: ranked.length,
      minScore: settings.minScore,
      issues: ranked.slice(0, max).map(serializeRow),
    };
    if (resolved.fallback) {
      result.requestedProjectKey = requestedKey || null;
      result.fallbackNote =
        resolved.fallback.reason === 'no-key-given'
          ? `No project key was given, so I used ${resolved.projectKey} (${resolved.fallback.name}), the first project with stuck work.`
          : `${requestedKey} has no issues, so I used ${resolved.projectKey} (${resolved.fallback.name}), the first project with stuck work.`;
    } else if (resolved.healthy) {
      result.note = `${resolved.projectKey} has no stuck issues at or above score ${settings.minScore} right now.`;
    }
    return result;
  } catch (e) {
    return { error: `Could not list stuck issues: ${String((e && e.message) || e)}` };
  }
}

export async function explainIssue(payload) {
  try {
    const issueKey = requiredKey(payload, 'issueKey');
    if (!issueKey) return { error: 'Give me an issue key, for example TEAM-123.' };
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
    if (!issueKey) return { error: 'Give me an issue key, for example TEAM-123.' };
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
    const requestedKey = requiredKey(payload, 'projectKey');
    const settings = await getSettings();
    const resolved = await resolveProjectWithStuckWork(requestedKey, settings);
    if (!resolved.projectKey) {
      return { error: 'No project with stuck work was found. Give me a project key, for example MOBL.' };
    }
    const projectKey = resolved.projectKey;
    const ranked = resolved.ranked;
    const digest = buildDigest({
      projectKey,
      generatedAt: new Date().toISOString(),
      ranked,
      minScore: settings.minScore,
    });
    const result = {
      projectKey,
      stuckCount: ranked.length,
      digestText: digest.text,
      note: 'Draft only — this action does not create a Confluence page. The Stuck Radar dashboard or the weekly scheduled trigger publishes the digest page.',
    };
    if (resolved.fallback) {
      result.requestedProjectKey = requestedKey || null;
      result.fallbackNote =
        resolved.fallback.reason === 'no-key-given'
          ? `No project key was given, so I drafted the digest for ${projectKey} (${resolved.fallback.name}), the first project with stuck work.`
          : `${requestedKey} has no issues, so I drafted the digest for ${projectKey} (${resolved.fallback.name}), the first project with stuck work.`;
    }
    return result;
  } catch (e) {
    return { error: `Could not draft the digest: ${String((e && e.message) || e)}` };
  }
}
