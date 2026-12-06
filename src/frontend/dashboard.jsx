// Stuck Radar — dashboard (jira:projectPage, UI Kit).
// Ranked stuck list for the project, with filters, counts, digest controls,
// and settings (Confluence space, score threshold, digest projects).
import React, { useEffect, useRef, useState } from 'react';
import ForgeReconciler, {
  Button,
  DynamicTable,
  Heading,
  Inline,
  Lozenge,
  SectionMessage,
  Select,
  Spinner,
  Stack,
  Strong,
  Text,
  Textfield,
  useProductContext,
} from '@forge/react';
import { invoke } from '@forge/bridge';

const FILTER_OPTIONS = [
  { label: 'All stuck work', value: 'all' },
  { label: 'Blocked', value: 'blocked' },
  { label: 'Stale', value: 'stale' },
  { label: 'Orphaned', value: 'orphaned' },
  { label: 'No spec linked', value: 'no-spec' },
  { label: 'Overdue', value: 'overdue' },
];

const MIN_SCORE_OPTIONS = [
  { label: '10 — show almost everything', value: '10' },
  { label: '25 — at risk and above (default)', value: '25' },
  { label: '45 — stuck and above', value: '45' },
  { label: '70 — critical only', value: '70' },
];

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

function selectedValue(option, fallback) {
  if (option && typeof option === 'object') return option.value ?? fallback;
  if (typeof option === 'string') return option;
  return fallback;
}

const App = () => {
  const context = useProductContext();
  const contextProjectKey = context?.extension?.project?.key || null;
  const [projectKey, setProjectKey] = useState(contextProjectKey);
  const [projects, setProjects] = useState([]);
  const [data, setData] = useState(null);
  const [filter, setFilter] = useState('all');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [notice, setNotice] = useState(null);
  const [settingsForm, setSettingsForm] = useState({ spaceKey: '', minScore: '25', projectKeys: '' });
  const [saving, setSaving] = useState(false);
  const [generating, setGenerating] = useState(false);
  // Loads overlap (context resolves, then the user switches project): only
  // the latest response may touch state, or a slow earlier load could
  // overwrite fresh data with an empty result ("0 stuck issues").
  const loadSeq = useRef(0);

  const load = async (key) => {
    const seq = ++loadSeq.current;
    setLoading(true);
    setError(null);
    try {
      const result = await invoke('getDashboardData', { projectKey: key || '' });
      if (seq !== loadSeq.current) return;
      if (result && result.fetchError) {
        // The fetch itself failed: show the failure, never a zero-count list.
        if (result.projects) setProjects(result.projects);
        if (result.settings) {
          setSettingsForm({
            spaceKey: result.settings.spaceKey || '',
            minScore: String(result.settings.minScore ?? 25),
            projectKeys: (result.settings.projectKeys || []).join(', '),
          });
        }
        setData(null);
        setError(`Could not load stuck work for ${result.projectKey || key}: ${result.fetchError} — try Refresh.`);
        return;
      }
      setData(result);
      if (result && result.projects) setProjects(result.projects);
      if (result && result.fallback) {
        setProjectKey(result.projectKey);
        setNotice({ appearance: 'information', text: result.fallbackNote });
      } else if (result && result.emptyNote) {
        setNotice({ appearance: 'warning', text: result.emptyNote });
      }
      if (result && result.settings) {
        setSettingsForm({
          spaceKey: result.settings.spaceKey || '',
          minScore: String(result.settings.minScore ?? 25),
          projectKeys: (result.settings.projectKeys || []).join(', '),
        });
      }
    } catch (e) {
      setError(`Could not load stuck work: ${e && e.message ? e.message : e}`);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (contextProjectKey) setProjectKey(contextProjectKey);
    load(contextProjectKey || '');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [contextProjectKey]);

  const rows = (data?.ranked || []).filter((row) => {
    if (filter === 'all') return true;
    const flag = { blocked: 'blocked', stale: 'stale', orphaned: 'orphaned', 'no-spec': 'noSpec', overdue: 'overdue' }[filter];
    return row.flags && row.flags[flag];
  });

  const onGenerateDigest = async () => {
    if (!projectKey) return;
    setGenerating(true);
    setNotice(null);
    try {
      const result = await invoke('generateDigestNow', { projectKey, spaceKey: settingsForm.spaceKey });
      if (result.error) setNotice({ appearance: 'warning', text: result.error });
      else {
        // The space can change under us (a stale auto-detected value
        // overridden by the project's linked pages): keep the form in
        // sync so the next generate and the saved setting agree.
        if (result.spaceKey && result.spaceKey !== settingsForm.spaceKey) {
          setSettingsForm((f) => ({ ...f, spaceKey: result.spaceKey }));
        }
        // The notice ALWAYS names the space: the 2026-12-06 re-test
        // created the page in the wrong space and the old notice
        // ("Digest created for MOBL: 50 stuck issue(s).") gave no hint
        // where it went.
        const spaceNote = result.spaceAutoDetected
          ? ' The space was auto-detected and saved to settings.'
          : '';
        setNotice({ appearance: 'success', text: `Digest ${result.updated ? 'updated' : 'created'} for ${projectKey} in space ${result.spaceKey || '(unknown)'}: ${result.stuckCount} stuck issue(s).${spaceNote}` });
      }
    } catch (e) {
      setNotice({ appearance: 'error', text: `Digest failed: ${e && e.message ? e.message : e}` });
    } finally {
      setGenerating(false);
    }
  };

  const onSaveSettings = async () => {
    setSaving(true);
    setNotice(null);
    try {
      const result = await invoke('saveSettings', {
        spaceKey: settingsForm.spaceKey,
        minScore: parseInt(settingsForm.minScore, 10),
        projectKeys: settingsForm.projectKeys.split(',').map((s) => s.trim()).filter(Boolean),
      });
      setData((prev) => (prev ? { ...prev, settings: result.settings } : prev));
      setNotice({ appearance: 'success', text: 'Settings saved. The weekly digest will use these projects and space.' });
    } catch (e) {
      setNotice({ appearance: 'error', text: `Could not save settings: ${e && e.message ? e.message : e}` });
    } finally {
      setSaving(false);
    }
  };

  return (
    <Stack space="space.200">
      <Heading size="large">Stuck Radar</Heading>
      <Text>Blocked, stale, and orphaned work in this project — ranked by a deterministic 0–100 Stuck Score. Scores recompute from live Jira data on every load; nothing here is guessed.</Text>

      {error && (
        <SectionMessage appearance="error">
          <Text>{error}</Text>
        </SectionMessage>
      )}
      {notice && (
        <SectionMessage appearance={notice.appearance}>
          <Text>{notice.text}</Text>
        </SectionMessage>
      )}

      <Inline space="space.100" alignBlock="center">
        <Select
          label="Project"
          placeholder="Choose a project"
          options={projects.map((p) => ({ label: `${p.key} — ${p.name}`, value: p.key }))}
          value={projectKey ? { label: projectKey, value: projectKey } : undefined}
          onChange={(option) => {
            const key = selectedValue(option, '');
            setProjectKey(key);
            load(key);
          }}
        />
        <Button appearance="primary" onClick={() => load(projectKey)} isDisabled={loading}>
          Refresh
        </Button>
        <Button onClick={onGenerateDigest} isDisabled={!projectKey || generating}>
          {generating ? 'Generating…' : 'Generate digest now'}
        </Button>
      </Inline>

      {loading && <Spinner size="medium" />}

      {!loading && data && projectKey && (
        <Stack space="space.200">
          <Inline space="space.100">
            <Lozenge appearance="removed">{data.counts.critical} critical</Lozenge>
            <Lozenge appearance="moved">{data.counts.stuck} stuck</Lozenge>
            <Lozenge appearance="inprogress">{data.counts.atRisk} at risk</Lozenge>
            <Text>{data.counts.total} stuck issue(s) at or above score {data.settings.minScore}</Text>
          </Inline>

          <Select
            label="Filter"
            options={FILTER_OPTIONS}
            value={FILTER_OPTIONS.find((o) => o.value === filter)}
            onChange={(option) => setFilter(selectedValue(option, 'all'))}
          />

          {rows.length === 0 ? (
            <SectionMessage appearance="success">
              <Text>No stuck work matches this filter. Either the project is healthy, or nothing scores at or above {data.settings.minScore} yet.</Text>
            </SectionMessage>
          ) : (
            <DynamicTable
              head={{
                cells: [
                  { key: 'issue', content: 'Issue' },
                  { key: 'score', content: 'Score' },
                  { key: 'why', content: 'Why stuck' },
                  { key: 'owner', content: 'Owner' },
                  { key: 'updated', content: 'Last update' },
                ],
              }}
              rows={rows.map((row) => ({
                key: row.key,
                cells: [
                  { key: 'issue', content: <Text><Strong>{row.key}</Strong> — {row.summary}</Text> },
                  { key: 'score', content: <Lozenge appearance={severityAppearance(row.severity)}>{row.score} · {row.severity}</Lozenge> },
                  { key: 'why', content: <Text>{row.reasons.join('; ')}</Text> },
                  { key: 'owner', content: <Text>{row.assignee}</Text> },
                  { key: 'updated', content: <Text>{daysAgo(row.updated)}</Text> },
                ],
              }))}
            />
          )}
        </Stack>
      )}

      {!loading && data && !projectKey && (
        <SectionMessage appearance="information">
          <Text>Pick a project above to see its stuck work.</Text>
        </SectionMessage>
      )}

      <Heading size="medium">Digest settings</Heading>
      <Text>The weekly digest runs every week and writes one Confluence page per configured project. It needs a Confluence space key and at least one project.</Text>
      <Textfield
        label="Confluence space key for the digest"
        placeholder="For example: TEAM"
        value={settingsForm.spaceKey}
        onChange={(e) => setSettingsForm((f) => ({ ...f, spaceKey: e.target.value }))}
      />
      <Text>Save it blank to auto-detect: the digest uses the space most linked from this project's pages, or the first space it can write to. The detected space is saved here. A space saved by auto-detection is re-checked against this project's linked pages every time a digest is generated — if the project links a different space, the digest follows the links. A space you save here yourself is always used as-is.</Text>
      <Textfield
        label="Digest projects (comma-separated project keys)"
        placeholder="For example: MOBL, TEAM"
        value={settingsForm.projectKeys}
        onChange={(e) => setSettingsForm((f) => ({ ...f, projectKeys: e.target.value }))}
      />
      <Select
        label="Minimum score shown on the dashboard"
        options={MIN_SCORE_OPTIONS}
        value={MIN_SCORE_OPTIONS.find((o) => o.value === settingsForm.minScore)}
        onChange={(option) => setSettingsForm((f) => ({ ...f, minScore: selectedValue(option, '25') }))}
      />
      <Inline space="space.100">
        <Button appearance="primary" onClick={onSaveSettings} isDisabled={saving}>
          {saving ? 'Saving…' : 'Save settings'}
        </Button>
      </Inline>
    </Stack>
  );
};

ForgeReconciler.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
