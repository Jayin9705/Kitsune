import { Fragment, useMemo, useState } from 'react';
import type { AgentEntry } from '@shared/types';
import { jay, useBridgeData } from '@/lib/bridge';
import { Badge, Card, Empty, ErrorNote, KV, type BadgeTone } from '@/components/Card';

function protoTone(protocol: string | undefined): BadgeTone {
  const p = (protocol ?? '').toLowerCase();
  if (!p) return 'muted';
  if (p.includes('gui')) return 'warn';
  if (p.includes('stdio') || p.includes('cli') || p.includes('acp')) return 'ok';
  if (p.includes('http') || p.includes('openai') || p.includes('rest') || p.includes('ws')) return 'gold';
  return 'muted';
}

interface IndexedAgent {
  agent: AgentEntry;
  haystack: string;
}

function buildHaystack(agent: AgentEntry): string {
  return [
    agent.id,
    agent.label,
    agent.kind,
    agent.bin,
    agent.npmPackage,
    agent.protocol,
    agent.upstreamBaseURL,
  ]
    .filter((v): v is string => typeof v === 'string')
    .join(' ')
    .toLowerCase();
}

export function Agents() {
  const agents = useBridgeData(() => jay.agents.list(), [] as AgentEntry[]);
  const [query, setQuery] = useState('');
  const [openId, setOpenId] = useState<string | null>(null);

  const indexed = useMemo<IndexedAgent[]>(
    () => agents.data.map((agent) => ({ agent, haystack: buildHaystack(agent) })),
    [agents.data],
  );

  const q = query.trim().toLowerCase();
  const rows = useMemo(
    () => (q ? indexed.filter((item) => item.haystack.includes(q)).map((item) => item.agent) : agents.data),
    [indexed, agents.data, q],
  );

  const openDetail = useMemo(() => {
    if (!openId) return null;
    const target = agents.data.find((a) => a.id === openId);
    if (!target) return null;
    return {
      id: target.id,
      installJson: target.install ? JSON.stringify(target.install, null, 2) : '—',
      rawJson: JSON.stringify(target, null, 2),
    };
  }, [agents.data, openId]);

  return (
    <Card
      title="智能体模板"
      subtitle="jay.agents.list() · 14 个 LLM CLI + 1 个 gui 桌面控制面（shared/agents.json 或 vendor/agents.json）"
      flush
      actions={
        <>
          <Badge tone="gold">{agents.data.length} agents</Badge>
          <input
            className="search"
            type="search"
            value={query}
            placeholder="搜索 id / label / bin / npm / protocol"
            onChange={(e) => setQuery(e.target.value)}
          />
          <button type="button" className="btn btn--ghost" onClick={agents.reload} disabled={agents.loading}>
            {agents.loading ? '读取中…' : '刷新'}
          </button>
        </>
      }
    >
      {agents.error ? <ErrorNote>{agents.error}</ErrorNote> : null}
      {agents.data.length === 0 && !agents.loading ? (
        <Empty>没有读到 agent 目录：确认 shared/agents.json 或 vendor/agents.json 存在，且后端/主进程可读。</Empty>
      ) : (
        <div className="tablewrap">
          <table className="table">
            <thead>
              <tr>
                <th>id</th>
                <th>label</th>
                <th>bin</th>
                <th>npmPackage</th>
                <th>upstream</th>
                <th>协议</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((agent) => {
                const open = openDetail?.id === agent.id;
                return (
                  <Fragment key={agent.id}>
                    <tr
                      className={open ? 'row row--open' : 'row'}
                      onClick={() => setOpenId(open ? null : agent.id)}
                    >
                      <td className="mono">{agent.id}</td>
                      <td>{agent.label}</td>
                      <td className="mono dim">{agent.bin ?? '—'}</td>
                      <td className="mono dim">{agent.npmPackage ?? '—'}</td>
                      <td className="mono dim break">{agent.upstreamBaseURL ?? '—'}</td>
                      <td>
                        <Badge tone={protoTone(agent.protocol)}>{agent.protocol ?? '—'}</Badge>
                      </td>
                    </tr>
                    {open && openDetail ? (
                      <tr className="row row--detail">
                        <td colSpan={6}>
                          <KV
                            columns={2}
                            rows={[
                              { k: 'kind', v: <span className="mono">{agent.kind ?? '—'}</span> },
                              { k: 'binEnv', v: <span className="mono">{agent.binEnv ?? '—'}</span> },
                              { k: 'baseUrlEnv', v: <span className="mono">{agent.baseUrlEnv ?? '—'}</span> },
                              { k: 'authTokenEnv', v: <span className="mono">{agent.authTokenEnv ?? '—'}</span> },
                              {
                                k: 'install',
                                v: <pre className="codeblock mono">{openDetail.installJson}</pre>,
                              },
                              {
                                k: 'raw',
                                v: <pre className="codeblock mono">{openDetail.rawJson}</pre>,
                              },
                            ]}
                          />
                        </td>
                      </tr>
                    ) : null}
                  </Fragment>
                );
              })}
            </tbody>
          </table>
          {rows.length === 0 ? <Empty>没有匹配 “{query}” 的 agent。</Empty> : null}
        </div>
      )}
    </Card>
  );
}
