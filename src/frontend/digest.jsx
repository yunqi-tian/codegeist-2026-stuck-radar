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

const LOAD_TIMEOUT_MS = 25000;
const GENERATE_TIMEOUT_MS = 25000;

const App = () => {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [notice, setNotice] = useState(null);
  const [generating, setGenerating] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  // Loads overlap (StrictMode mounts twice; the user can retry) and the
  // invoke itself can hang: only the latest load may touch state.
  //
  // The 2026-12-06 re-test showed this page spinning 90s+ (then 45s after
  // a reload) with no content and no error, DESPITE the v2.3.0 resolver
  // bound (20s) and the promise-race watchdog (25s) below. Both of those
  // bounds are timer-based, and so is this one — but they are NOT the
  // same timer, and that is the point: the load is now defended on three
  // independent layers, and the loading UI itself proves whether the
  // frontend bundle even mounted:
  //   1. the resolver bounds its whole work to 15s (incl. the settings
  //      reads, which used to sit outside the bound);
  //   2. the promise race below rejects at 25s if the invoke stalls;
  //   3. the standalone hard timer (hardTimer) sets the error state
  //      directly at 25s even if the promise machinery itself stalls —
  //      it does not go through Promise.race at all.
  // While loading, the page renders its heading, an elapsed-seconds
  // ticker and a Retry button instead of a bare spinner: if the ticker
  // advances, the JS event loop is alive; if the user still sees only a
  // bare platform spinner, the bundle never mounted and the hang is
  // outside this code entirely.
  const loadSeq = useRef(0);
  const hardTimer = useRef(null);
  const ticker = useRef(null);

  const clearLoadTimers = () => {
    if (hardTimer.current) {
      clearTimeout(hardTimer.current);
      hardTimer.current = null;
    }
    if (ticker.current) {
      clearInterval(ticker.current);
      ticker.current = null;
    }
  };

  const load = async () => {
    const seq = ++loadSeq.current;
    setLoading(true);
    setError(null);
    setElapsed(0);
    clearLoadTimers();
    // Layer 3: standalone hard timer — sets the error state directly,
    // independent of the promise race. Cleared when the load settles
    // (see finally), so it can never fire after a successful load.
    hardTimer.current = setTimeout(() => {
      if (seq !== loadSeq.current) return;
      setError('The digest is taking too long to load (over 25 seconds). The project scan may be slow — try again, or open the Stuck Radar dashboard in Jira and set a digest project.');
      setLoading(false);
    }, LOAD_TIMEOUT_MS);
    // Elapsed-seconds ticker: proves the event loop is alive while loading.
    ticker.current = setInterval(() => setElapsed((s) => s + 1), 1000);
    // Layer 2: promise race — rejects at 25s if the invoke stalls.
    const watchdog = new Promise((_, reject) => {
      setTimeout(() => reject(new Error('load-timeout')), LOAD_TIMEOUT_MS);
    });
    try {
      const data = await Promise.race([invoke('getDigestPreview', {}), watchdog]);
      if (seq !== loadSeq.current) return;
      if (data && data.fetchError) {
        setError(`Could not load the digest for ${data.projectKey || 'this project'}: ${data.fetchError} — try again.`);
        setData(null);
      } else {
        setError(null);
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
      if (seq === loadSeq.current) {
        setLoading(false);
        clearLoadTimers();
      }
    }
  };

  useEffect(() => {
    // A load must never reject unhandled: an unhandled rejection leaves
    // the page on a bare spinner with no error state.
    load().catch((e) => {
      setError(`Could not load the digest: ${e && e.message ? e.message : e}`);
      setLoading(false);
    });
    return () => clearLoadTimers();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const onGenerate = async () => {
    if (!data || !data.projectKey) return;
    setGenerating(true);
    setNotice(null);
    // The generate invoke gets the same 25s race: a hung invoke must
    // never leave the button on "Generating…" forever.
    const watchdog = new Promise((_, reject) => {
      setTimeout(() => reject(new Error('generate-timeout')), GENERATE_TIMEOUT_MS);
    });
    try {
      const result = await Promise.race([
        invoke('generateDigestNow', {
          projectKey: data.projectKey,
          spaceKey: data.settings.spaceKey,
        }),
        watchdog,
      ]);
      if (result.error) setNotice({ appearance: 'warning', text: result.error });
      else {
        // The notice ALWAYS names the space: the 2026-12-06 re-test
        // created the page in the wrong space and the old notice gave no
        // hint where it went.
        const spaceNote = result.spaceAutoDetected
          ? ' The space was auto-detected and saved to settings.'
          : '';
        setNotice({ appearance: 'success', text: `Digest ${result.updated ? 'updated' : 'created'} for ${data.projectKey} in space ${result.spaceKey || '(unknown)'}: ${result.stuckCount} stuck issue(s).${spaceNote}` });
        load();
      }
    } catch (e) {
      if (e && e.message === 'generate-timeout') {
        setNotice({ appearance: 'error', text: 'Digest generation is taking too long (over 25 seconds) — try again.' });
      } else {
        setNotice({ appearance: 'error', text: `Digest failed: ${e && e.message ? e.message : e}` });
      }
    } finally {
      setGenerating(false);
    }
  };

  if (loading) {
    return (
      <Stack space="space.200">
        <Heading size="large">Stuck Radar — Weekly Digest</Heading>
        <Text>Loading the digest… ({elapsed}s)</Text>
        <Spinner size="medium" />
        <Inline space="space.100">
          <Button onClick={() => load()}>Retry</Button>
        </Inline>
      </Stack>
    );
  }
  if (error) {
    return (
      <Stack space="space.200">
        <Heading size="large">Stuck Radar — Weekly Digest</Heading>
        <SectionMessage appearance="error">
          <Text>{error}</Text>
        </SectionMessage>
        <Inline space="space.100">
          <Button appearance="primary" onClick={() => load()}>Retry</Button>
        </Inline>
      </Stack>
    );
  }
  if (!data) {
    return (
      <Stack space="space.200">
        <Heading size="large">Stuck Radar — Weekly Digest</Heading>
        <SectionMessage appearance="error">
          <Text>Could not load the digest — try again.</Text>
        </SectionMessage>
        <Inline space="space.100">
          <Button appearance="primary" onClick={() => load()}>Retry</Button>
        </Inline>
      </Stack>
    );
  }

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
            in space {data.spaceKey || data.settings.spaceKey || '(no space set)'}{data.spaceAutoDetected ? ' (auto-detected from this project’s linked pages)' : ''}.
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
