// Stuck Radar — "Why stuck?" issue panel (jira:issuePanel, UI Kit).
// Score breakdown, blockers, linked Confluence pages, Teamwork Graph context,
// and a one-click suggested next step posted as a Jira comment.
import React, { useEffect, useState } from 'react';
import ForgeReconciler, {
  Button,
  Heading,
  Inline,
  Link,
  Lozenge,
  SectionMessage,
  Spinner,
  Stack,
  Text,
  useProductContext,
} from '@forge/react';
import { invoke } from '@forge/bridge';

function severityAppearance(severity) {
  if (severity === 'Critical') return 'removed';
  if (severity === 'Stuck') return 'moved';
  if (severity === 'At risk') return 'inprogress';
  return 'success';
}

function daysAgo(iso) {
  if (!iso) return '—';
  const days = Math.floor((Date.now() - new Date(iso).getTime()) / 86400000);
  if (days <= 0) return 'today';
  return `${days}d ago`;
}

const App = () => {
  const context = useProductContext();
  const issueKey = context?.extension?.issue?.key || null;
  const issueId = context?.extension?.issue?.id || null;
  const cloudId = context?.cloudId || null;
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [posting, setPosting] = useState(false);
  const [posted, setPosted] = useState(null);

  useEffect(() => {
    if (!issueKey) {
      setLoading(false);
      return;
    }
    invoke('getIssuePanelData', { issueKey, issueId, cloudId })
      .then(setData)
      .catch((e) => setError(`Could not analyse this issue: ${e && e.message ? e.message : e}`))
      .finally(() => setLoading(false));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [issueKey]);

  const onPostComment = async () => {
    setPosting(true);
    setPosted(null);
    try {
      const result = await invoke('postNextStepComment', { issueKey });
      if (result.error) setPosted({ appearance: 'error', text: result.error });
      else setPosted({ appearance: 'success', text: `Posted as a comment on ${issueKey}: “${result.text}”` });
    } catch (e) {
      setPosted({ appearance: 'error', text: `Could not post the comment: ${e && e.message ? e.message : e}` });
    } finally {
      setPosting(false);
    }
  };

  if (loading) return <Spinner size="medium" />;
  if (!issueKey) {
    return (
      <SectionMessage appearance="information">
        <Text>Open this panel on a Jira issue to see why it is stuck.</Text>
      </SectionMessage>
    );
  }
  if (error) {
    return (
      <SectionMessage appearance="error">
        <Text>{error}</Text>
      </SectionMessage>
    );
  }
  if (!data) return <Spinner size="medium" />;

  const graph = data.graphContext || { available: false, notes: [] };

  return (
    <Stack space="space.200">
      <Inline space="space.100" alignBlock="center">
        <Heading size="medium">Why stuck?</Heading>
        <Lozenge appearance={severityAppearance(data.severity)}>
          {data.score} · {data.severity}
        </Lozenge>
      </Inline>
      <Text>
        {data.issue.key} — {data.issue.summary} · {data.issue.status} · Owner: {data.issue.assignee} · Last update {daysAgo(data.issue.updated)}
      </Text>

      <Heading size="small">Score breakdown (out of 100)</Heading>
      <Stack space="space.100">
        <Text>Staleness: {data.breakdown.staleness} / 30 — no update in {data.daysStale} day(s)</Text>
        <Text>Blocked: {data.breakdown.blocked} / 30</Text>
        <Text>Orphaned: {data.breakdown.orphaned} / 20</Text>
        <Text>Missing spec: {data.breakdown.noSpec} / 10</Text>
        <Text>Overdue: {data.breakdown.overdue} / 10</Text>
      </Stack>
      {data.reasons.length > 0 && (
        <Stack space="space.050">
          {data.reasons.map((reason, i) => (
            <Text key={i}>• {reason}</Text>
          ))}
        </Stack>
      )}
      {data.reasons.length === 0 && (
        <SectionMessage appearance="success">
          <Text>No stuck signals on this issue right now.</Text>
        </SectionMessage>
      )}

      <Heading size="small">Blockers</Heading>
      {data.blockers.length === 0 ? (
        <Text>No unresolved blockers. {data.blockedByResolved.length > 0 ? `Still linked as blocked by resolved ${data.blockedByResolved.map((b) => b.key).join(', ')} — consider removing the stale link.` : ''}</Text>
      ) : (
        <Stack space="space.050">
          {data.blockers.map((b) => (
            <Text key={b.key}>• {b.key} — {b.summary} ({b.status}){b.assignee ? ` · Owner: ${b.assignee}` : (b.assigneeKnown ? ' · Unassigned' : '')}</Text>
          ))}
        </Stack>
      )}
      {data.blocks.length > 0 && (
        <Text>This issue blocks: {data.blocks.map((b) => b.key).join(', ')}</Text>
      )}

      <Heading size="small">Linked Confluence pages</Heading>
      {data.linkedConfluencePages.length === 0 ? (
        <Text>No Confluence spec or decision page is linked to this issue.</Text>
      ) : (
        <Stack space="space.050">
          {data.linkedConfluencePages.map((page, i) => (
            <Text key={i}>
              • <Link href={page.url}>{page.title}</Link> ({page.source === 'linked' ? 'linked' : 'mentions this issue'})
            </Text>
          ))}
        </Stack>
      )}

      <Heading size="small">Teamwork Graph context</Heading>
      {!graph.available ? (
        <SectionMessage appearance="information">
          <Text>{(graph.notes && graph.notes[0]) || 'Teamwork Graph is not available on this site. Jira and Confluence data above is unaffected.'}</Text>
        </SectionMessage>
      ) : (
        <Stack space="space.050">
          <Text>Owner also has {graph.assigneeOpenCount} other open issue(s) assigned.</Text>
          {graph.assigneeTeams.length > 0 && <Text>Owner teams: {graph.assigneeTeams.join(', ')}</Text>}
          {graph.goals.length > 0 && <Text>Linked goals: {graph.goals.map((g) => g.name).join(', ')}</Text>}
          {graph.commentersLast90Days.length > 0 && (
            <Text>Most active commenters (90 days): {graph.commentersLast90Days.slice(0, 3).map((c) => `${c.name} (${c.comments})`).join(', ')}</Text>
          )}
          {graph.notes.map((note, i) => (
            <Text key={i}>{note}</Text>
          ))}
        </Stack>
      )}

      <Heading size="small">Suggested next step</Heading>
      <Text>{data.nextStep}</Text>
      <Inline space="space.100">
        <Button appearance="primary" onClick={onPostComment} isDisabled={posting}>
          {posting ? 'Posting…' : 'Post as comment'}
        </Button>
      </Inline>
      {posted && (
        <SectionMessage appearance={posted.appearance}>
          <Text>{posted.text}</Text>
        </SectionMessage>
      )}
    </Stack>
  );
};

ForgeReconciler.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
