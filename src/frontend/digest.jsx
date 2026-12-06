// Stuck Radar — Confluence surfaces (confluence:macro + confluence:globalPage,
// UI Kit). Shows the latest weekly digest summary and the current top stuck
// issues for the configured project, with a button to generate a fresh digest.
import React, { useEffect, useRef, useState } from 'react';
import ForgeReconciler, {
  Button,
  DynamicTable,
  Heading,
  Inline,
  Lozenge,
  SectionMessage,
  Spinner,
  Stack,
  Strong,
  Text,
} from '@forge/react';
import { invoke } from '@forge/bridge';

function severityAppearance(severity) {
  if (severity === 'Critical') return 'removed';
  if (severity === 'Stuck') return 'moved';
  if (severity === 'At risk') return 'inprogress';
  return 'success';
}

const App = () => {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [notice, setNotice] = useState(null);
  const [generating, setGenerating] = useState(false);
  // Loads overlap (StrictMode mounts twice; the user can retry) and the
  // invoke itself can hang: only the latest load may touch state, and a
  // load that has not answered in 25s shows a real error instead of
  // spinning forever (2026-12-06 re-test: ~80s spinner, no content,
  // no error). The resolver also bounds itself to 20s, so the watchdog
  // here is the second line of defence.
  const loadSeq = useRef(0);

  const load = async () => {
    const seq = ++loadSeq.current;
    setLoading(true);
    setError(null);
    const watchdog = new Promise((_, reject) => {
      setTimeout(() => reject(new Error('load-timeout')), 25000);
    });
    try {
      const data = await Promise.race([invoke('getDigestPreview', {}), watchdog]);
      if (seq !== loadSeq.current) return;
      if (data && data.fetchError) {
        setError(`Could not load the digest for ${data.projectKey || 'this project'}: ${data.fetchError} — try again.`);
        setData(null);
      } else {
        setData(data);
      }
    } catch (e) {
      if (seq !== loadSeq.current) return;
      if (e && e.message === 'load-timeout') {
        setError('The digest is taking too long to load (over 25 seconds). The project scan may be slow — try again, or open the Stuck Radar dashboard in Jira and set a digest project.');
      } else {
        setError(`Could not load the digest: ${e && e.message ? e.message : e}`);
      }
    } finally {
      if (seq === loadSeq.current) setLoading(false);
    }
  };

  useEffect(() => {
    load();
  }, []);

  const onGenerate = async () => {
    if (!data || !data.projectKey) return;
    setGenerating(true);
    setNotice(null);
    try {
      const result = await invoke('generateDigestNow', {
        projectKey: data.projectKey,
        spaceKey: data.settings.spaceKey,
      });
      if (result.error) setNotice({ appearance: 'warning', text: result.error });
      else {
        const spaceNote = result.spaceAutoDetected
          ? ` Confluence space ${result.spaceKey} was auto-detected and saved to settings.`
          : '';
        setNotice({ appearance: 'success', text: `Digest ${result.updated ? 'updated' : 'created'}: ${result.stuckCount} stuck issue(s).${spaceNote}` });
        load();
      }
    } catch (e) {
      setNotice({ appearance: 'error', text: `Digest failed: ${e && e.message ? e.message : e}` });
    } finally {
      setGenerating(false);
    }
  };

  if (loading) return <Spinner size="medium" />;
  if (error) {
    return (
      <SectionMessage appearance="error">
        <Text>{error}</Text>
      </SectionMessage>
    );
  }
  if (!data) return <Spinner size="medium" />;

  return (
    <Stack space="space.200">
      <Heading size="large">Stuck Radar — Weekly Digest</Heading>
      {notice && (
        <SectionMessage appearance={notice.appearance}>
          <Text>{notice.text}</Text>
        </SectionMessage>
      )}
      {data.fallbackNote && (
        <SectionMessage appearance="information">
          <Text>{data.fallbackNote}</Text>
        </SectionMessage>
      )}

      {!data.configured ? (
        <SectionMessage appearance="information">
          <Text>
            Stuck Radar is not configured yet. Open the Stuck Radar dashboard in Jira, set a Confluence space key
            and at least one digest project, and the weekly digest will appear here.
          </Text>
        </SectionMessage>
      ) : (
        <Stack space="space.200">
          <Text>
            Top stuck work in {data.projectKey} right now. The full weekly digest is published as a Confluence page
            in space {data.settings.spaceKey || '(no space set)'}.
          </Text>
          {data.lastDigest && data.lastDigest.results && (
            <Text>
              Last digest run: {data.lastDigest.runAt ? new Date(data.lastDigest.runAt).toISOString().slice(0, 10) : 'unknown'} —{' '}
              {data.lastDigest.results.map((r) => `${r.projectKey}: ${r.stuckCount ?? '?'} stuck`).join('; ')}
            </Text>
          )}
          <Inline space="space.100">
            <Button appearance="primary" onClick={onGenerate} isDisabled={generating}>
              {generating ? 'Generating…' : 'Generate digest now'}
            </Button>
          </Inline>
          {data.ranked.length === 0 ? (
            <SectionMessage appearance="success">
              <Text>No stuck work in {data.projectKey} at or above score {data.settings.minScore}.</Text>
            </SectionMessage>
          ) : (
            <DynamicTable
              head={{
                cells: [
                  { key: 'issue', content: 'Issue' },
                  { key: 'score', content: 'Score' },
                  { key: 'why', content: 'Why stuck' },
                  { key: 'owner', content: 'Owner' },
                ],
              }}
              rows={data.ranked.map((row) => ({
                key: row.key,
                cells: [
                  { key: 'issue', content: <Text><Strong>{row.key}</Strong> — {row.summary}</Text> },
                  { key: 'score', content: <Lozenge appearance={severityAppearance(row.severity)}>{row.score} · {row.severity}</Lozenge> },
                  { key: 'why', content: <Text>{row.reasons.join('; ')}</Text> },
                  { key: 'owner', content: <Text>{row.assignee}</Text> },
                ],
              }))}
            />
          )}
        </Stack>
      )}
    </Stack>
  );
};

ForgeReconciler.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
