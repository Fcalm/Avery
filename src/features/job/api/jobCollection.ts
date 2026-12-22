import { useEffect, useRef } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { JobCollectionInput } from '@avery/contracts';
import { platformClient, Unwrap } from '../../../shared/platform/platformClient';

import { StartManualJobCollection } from './manualJobCollection';

const TaskKey = ['workspace', 'job-collection-task'] as const;
const SourcesKey = ['workspace', 'recruitment-sources'] as const;

/** 岗位页即使关闭采集弹窗也继续读取在途任务；重新进入页面恢复后端最新任务。 */
export function useJobCollection(open: boolean) {
  const client = useQueryClient();
  const sources = useQuery({ queryKey: SourcesKey, queryFn: () => Unwrap(platformClient.workspace.ListRecruitmentSources()), enabled: open });
  const task = useQuery({
    queryKey: TaskKey, queryFn: () => Unwrap(platformClient.workspace.GetJobCollectionTask()),
    refetchInterval: (query) => query.state.data?.status === 'running' ? 1000 : false,
  });
  const observed = useRef('');
  useEffect(() => {
    const current = task.data;
    if (!current) return;
    const marker = `${current.taskId}:${current.collected}:${current.status}`;
    if (observed.current === marker) return;
    observed.current = marker;
    void client.invalidateQueries({ queryKey: ['workspace', 'job-candidates'] });
    if (current.status !== 'running') void client.invalidateQueries({ queryKey: SourcesKey });
  }, [task.data, client]);
  const start = useMutation({
    mutationFn: (input: JobCollectionInput) => StartManualJobCollection(input, {
      ListSources: () => Unwrap(platformClient.workspace.ListRecruitmentSources()),
      EnableSource: (id) => Unwrap(platformClient.workspace.SetRecruitmentSourceEnabled(id, true)),
      Start: (request) => Unwrap(platformClient.workspace.StartJobCollection(request)),
    }),
    onSuccess: (result) => client.setQueryData(TaskKey, result),
    onSettled: () => client.invalidateQueries({ queryKey: SourcesKey }),
  });
  const cancel = useMutation({
    mutationFn: (id: string) => Unwrap(platformClient.workspace.CancelJobCollection(id)),
    onSuccess: (result) => client.setQueryData(TaskKey, result),
  });
  return { sources, task, start, cancel };
}
