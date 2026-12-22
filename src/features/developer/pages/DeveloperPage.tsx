import { useEffect, useState } from 'react';
import type { AgentObservability } from '@avery/contracts';
import { GetAgentObservability } from '../../../features/assistant/api/agentQueries';
import { Icon } from '../../../shared/components/Icon';
import { Button } from '../../../shared/components/UI';
import { useDeveloperConsole } from '../components/DeveloperConsoleContext';
import { EvaluationConsole } from '../components/EvaluationConsole';

const EmptyObservability: AgentObservability = { configured: false, model: '—', historySessions: 0, taskCount: 0, contextUsage: { inputTokens: 0, contextLimit: 256000, compressionCount: 0, compressionThreshold: 80 }, logs: [], traces: [] };

/** 运行日志与评测页共用标题栏和内容板块，会话轨迹仍在助手中查看。 */
function LogsPanel() {
  const [observability, setObservability] = useState<AgentObservability>(EmptyObservability);

  async function RefreshObservability() {
    setObservability((await GetAgentObservability()) ?? EmptyObservability);
  }

  useEffect(() => { void RefreshObservability(); }, []);

  return <div className="standard-page developer-page workspace-page">
    <header className="view-h">
      <h1>运行日志</h1>
      <div className="vh-act">
        <Button variant="quiet" onClick={() => void RefreshObservability()}><Icon name="refresh" size={15} />刷新</Button>
      </div>
    </header>
    <section className="developer-console workspace-list-panel" aria-label="本地运行记录">
      <header className="workspace-panel-head">
        <h2>本地运行记录</h2><span className="workspace-panel-count">{observability.logs.length} 条日志</span>
      </header>
      <div className="log-table">{observability.logs.length
        ? observability.logs.map((item, index) => <div key={`${item.time}-${item.event}-${index}`}><time>{item.time}</time><b className={item.level.toLowerCase()}>{item.level}</b><code>{item.event}</code><span>{item.detail}</span></div>)
        : <p className="empty-copy">暂无本地运行日志。</p>}</div>
    </section>
  </div>;
}

/** 开发者页主区：评估/对比视图由侧栏导航切换（状态在 DeveloperConsoleProvider），运行日志是独立的次级视图。 */
function DeveloperPage() {
  const { view } = useDeveloperConsole();
  return view === 'logs' ? <LogsPanel /> : <EvaluationConsole />;
}

export { DeveloperPage };
