import type { AtsSource, AtsType, CollectionContinuation, SourceResult, Transport } from '../../domain/ats-source';
export type { AtsSource, AtsType, CollectionContinuation, NormalizedJob, QuarantinedJob, SnapshotStatus, SourceHealth, SourceResult, Transport } from '../../domain/ats-source';

export interface ProbeResult {
  ats: AtsType;
  tenant: string;
  portalId?: string;
  orgId?: string;
  siteId?: string;
  mode?: 'campus' | 'social';
  /** 已验证的北森旧 CMS 公开列表协议，不以缺少 PortalId 直接认定不可采集。 */
  protocol?: 'beisen_cms';
  listUrl?: string;
  listHtml?: string;
  recruitmentUrl?: string;
  feishuPath?: string;
  directJobId?: string;
  companyName?: string;
  recruitType?: 1 | 2 | 12 | 13;
  transport: Transport;
}

export interface PublicResponse { status: number; body: string; url: string; etag?: string; lastModified?: string }
/** 缓存校验和飞书公开站点路由是固定用途字段，不开放任意请求头或认证信息。 */
export interface PublicRequest { method?: 'GET' | 'POST'; body?: unknown; bodyEncoding?: 'json' | 'form'; signal: AbortSignal; onRequest?: () => void; ifNoneMatch?: string; ifModifiedSince?: string; feishuPath?: string }
export interface PublicTransport {
  Request(url: string, input: PublicRequest): Promise<PublicResponse>;
}

export class AtsError extends Error {
  constructor(readonly code: string, message: string, readonly detectedPlatform?: string) { super(message); this.name = 'AtsError'; }
}

export interface AtsAdapter {
  readonly ats: AtsType;
  probe(source: AtsSource, transport: PublicTransport, signal: AbortSignal): Promise<ProbeResult>;
  collect(source: AtsSource, probe: ProbeResult, transport: PublicTransport, signal: AbortSignal, continuation?: CollectionContinuation): Promise<Pick<SourceResult, 'jobs' | 'quarantine' | 'snapshotStatus' | 'errors' | 'receivedCount' | 'continuation' | 'publicJobCount'>>;
}
