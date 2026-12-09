import { asUnknownRecord } from './claude-cli-adapter.types';
import { ClaudeNativeHelpers } from './claude-native-helpers';
import {
  locateClaudeSubagent,
  readClaudeSubagentTranscriptModel,
  sumClaudeSubagentTranscriptUsage,
  type ClaudeSubagentMeta,
  type ClaudeSubagentTranscriptUsage,
  type ClaudeTranscriptLocation,
} from './claude-subagent-meta';
import { computeProviderTokenCost } from '../../../shared/data/model-pricing';
export { claudeTranscriptLocation } from './claude-subagent-meta';
export type ClaudeSubagentModelSource = 'stream' | 'transcript' | 'requested';
export interface ClaudeSubagentUsage {
  toolUseId:string;
  finalContextTokens:number;
  toolUses:number;
  durationMs:number;
  final:boolean;
  /** Final samples only: the model the helper really ran (T6 / K3.8). */
  model?:string;
  modelSource?:ClaudeSubagentModelSource;
  /** Final samples only, from the helper's own meta file (T6 step 3). */
  agentType?:string;
  fork?:boolean;
  depth?:number;
  mode?:'foreground'|'background';
  /** Final samples only: usage summed from the helper's own transcript. */
  transcriptUsage?:{
    inputTokens:number;
    outputTokens:number;
    cacheReadTokens:number;
    cacheWriteTokens:number;
    cacheWrite5mTokens:number;
    cacheWrite1hTokens:number;
  };
  /** Final samples only: cost computed from transcript usage and the model's rate. */
  transcriptCost?:number;
}
/** Last context size is telemetry, not cumulative spend. No model-written text is retained. */
export function parseClaudeSubagentUsage(message:unknown):ClaudeSubagentUsage|null {
  const record=asUnknownRecord(message);
  const kind=record?.['subtype'] ?? record?.['type'];
  if (kind!=='task_progress' && kind!=='task_notification') return null;
  const usage=asUnknownRecord(record?.['usage']);
  const id=record?.['tool_use_id'] ?? record?.['toolUseId'] ?? record?.['task_id'];
  if (!usage || typeof id!=='string' || !id) return null;
  const value=(snake:string,camel:string):number|undefined=>{
    const count=usage[snake] ?? usage[camel];
    return typeof count==='number' && Number.isFinite(count) && count>=0 ? count : undefined;
  };
  const tokens=value('total_tokens','totalTokens'), tools=value('tool_uses','toolUses'), duration=value('duration_ms','durationMs');
  if (tokens===undefined || tools===undefined || duration===undefined) return null;
  return {toolUseId:id,finalContextTokens:tokens,toolUses:tools,durationMs:duration,final:kind==='task_notification'};
}
/** Where the helper files live: a value, or a function read only when a helper finishes (the session id can change). */
export type ClaudeTranscriptLocationSource=ClaudeTranscriptLocation|(()=>ClaudeTranscriptLocation|null)|null;
/** The cost-log fields for a finished helper; absent details stay absent. */
export function subagentAttributionDetails(sample:ClaudeSubagentUsage) {
  return {
    ...(sample.model ? {model:sample.model} : {}),
    ...(sample.modelSource ? {helperModelSource:sample.modelSource} : {}),
    ...(sample.agentType ? {helperAgentType:sample.agentType} : {}),
    ...(sample.fork!==undefined ? {helperFork:sample.fork} : {}),
    ...(sample.depth!==undefined ? {helperDepth:sample.depth} : {}),
    ...(sample.mode ? {helperMode:sample.mode} : {}),
    ...(sample.transcriptUsage ? {helperTranscriptUsage:sample.transcriptUsage} : {}),
    ...(sample.transcriptCost!==undefined ? {helperTranscriptCost:sample.transcriptCost} : {}),
  };
}
const MAX_TRACKED=1000;
const SAFE_MODEL=/^[A-Za-z0-9._\[\]:-]{1,100}$/;
function remember<V>(map:Map<string,V>,key:string,value:V):void {
  map.delete(key);map.set(key,value);
  while (map.size>MAX_TRACKED) map.delete(map.keys().next().value!);
}
/** What a helper's file gained since `before` was taken: each figure clamped at zero, `models` only the entries after the earlier ones. */
function transcriptUsageSince(now:ClaudeSubagentTranscriptUsage,before:ClaudeSubagentTranscriptUsage):ClaudeSubagentTranscriptUsage {
  const gain=(a:number,b:number)=>Math.max(0,a-b);
  return {
    inputTokens:gain(now.inputTokens,before.inputTokens),
    outputTokens:gain(now.outputTokens,before.outputTokens),
    cacheReadTokens:gain(now.cacheReadTokens,before.cacheReadTokens),
    cacheWriteTokens:gain(now.cacheWriteTokens,before.cacheWriteTokens),
    cacheWrite5mTokens:gain(now.cacheWrite5mTokens,before.cacheWrite5mTokens),
    cacheWrite1hTokens:gain(now.cacheWrite1hTokens,before.cacheWrite1hTokens),
    models:now.models.slice(before.models.length),
  };
}
/** Final samples are summed this long after the finish notification: the CLI appends the helper's own final transcript line just after it, so a sum taken at the notification frame books only part of the run (LT-1091). `flush()` settles earlier. */
export const FINAL_SETTLE_MS=2000;
export interface ClaudeSubagentUsageTrackerOptions {
  /** Called with each settled final sample; the per-host wiring emits it as `subagent_usage`. */
  onFinal?:(sample:ClaudeSubagentUsage)=>void;
  settleMs?:number;
}
export class ClaudeSubagentUsageTracker {
  private readonly samples=new Map<string,ClaudeSubagentUsage>();
  private readonly finished=new Set<string>();
  private readonly timers=new Map<string,ReturnType<typeof setTimeout>>();
  private readonly onFinal:((sample:ClaudeSubagentUsage)=>void)|undefined;
  private readonly settleMs:number;
  private readonly ids=new Map<string,string>();
  private readonly ignoredTasks=new Set<string>();
  /** Helper tool-use id -> model on the helper's own forwarded frames. */
  private readonly models=new Map<string,string>();
  /** Helper tool-use id -> agent id (names the helper's files). */
  private readonly agentIds=new Map<string,string>();
  /** Helper agent id -> whole-file totals already counted. A continued helper finishes again under a new tool-use id and the same agent id; only what its file gained since is booked. Lives in the tracker, so after an app restart a continued helper is counted from its start once. */
  private readonly counted=new Map<string,ClaudeSubagentTranscriptUsage>();
  private location:ClaudeTranscriptLocationSource=null;
  constructor(options?:ClaudeSubagentUsageTrackerOptions) {
    this.onFinal=options?.onFinal;
    this.settleMs=options?.settleMs ?? FINAL_SETTLE_MS;
  }
  setLocation(location:ClaudeTranscriptLocationSource):void {this.location=location;}
  /** A frame the CLI tagged with the tool call that started its helper; main-thread frames are ignored. */
  observeAssistant(message:unknown):void {
    const raw=asUnknownRecord(message);
    const parent=raw?.['parent_tool_use_id'];
    if (raw?.['type']!=='assistant' || typeof parent!=='string' || !parent) return;
    const model=asUnknownRecord(raw['message'])?.['model'];
    if (typeof model==='string' && model!=='<synthetic>' && SAFE_MODEL.test(model)) remember(this.models,parent,model);
  }
  observe(message:unknown):ClaudeSubagentUsage|null {
    const raw=asUnknownRecord(message);
    if (raw?.['task_type']==='local_bash' && typeof raw['task_id']==='string') {
      this.ignoredTasks.add(raw['task_id']);
      while (this.ignoredTasks.size>10000) this.ignoredTasks.delete(this.ignoredTasks.values().next().value!);
    }
    if (raw?.['subtype']==='task_started' && raw['task_type']==='local_agent'
      && typeof raw['task_id']==='string' && typeof raw['tool_use_id']==='string') {
      this.ids.set(raw['task_id'],raw['tool_use_id']);
      remember(this.agentIds,raw['tool_use_id'],raw['task_id']);
    }
    if (raw?.['task_type']==='local_bash' || (typeof raw?.['task_id']==='string' && this.ignoredTasks.has(raw['task_id']))) return null;
    const sample=parseClaudeSubagentUsage(message);
    if (!sample) return null;
    sample.toolUseId=this.ids.get(sample.toolUseId) ?? sample.toolUseId;
    if (this.finished.has(sample.toolUseId) || this.timers.has(sample.toolUseId)) return null;
    this.samples.set(sample.toolUseId,sample);
    if (!sample.final) return sample;
    const timer=setTimeout(()=>{
      this.timers.delete(sample.toolUseId);
      try {this.settle(sample.toolUseId);} catch {/* telemetry must never break the turn */}
    },this.settleMs);
    timer.unref();
    this.timers.set(sample.toolUseId,timer);
    return null;
  }
  /** Settle a pending final now: sum its transcript, mark it done and hand the sample to `onFinal`. */
  private settle(id:string):void {
    const sample=this.samples.get(id);
    if (!sample) return;
    this.samples.delete(id);
    const enriched=this.enrich({...sample,final:true});
    this.finish(id);
    try {this.onFinal?.(enriched);} catch {/* telemetry must never break the turn */}
  }
  flush():ClaudeSubagentUsage[] {
    const finals:ClaudeSubagentUsage[]=[];
    for (const sample of [...this.samples.values()]) {
      finals.push(this.enrich({...sample,final:true}));
      this.finish(sample.toolUseId);
    }
    return finals;
  }
  /** Snapshot of helpers still in flight (not yet finalized). Only scalars; no model text. */
  getStoppedHelpers():Array<{toolUseId:string;agentId?:string;toolUses:number}> {
    const out:Array<{toolUseId:string;agentId?:string;toolUses:number}>=[];
    for (const sample of this.samples.values()) {
      if (sample.final) continue;
      out.push({toolUseId:sample.toolUseId,agentId:this.agentIds.get(sample.toolUseId),toolUses:sample.toolUses});
    }
    return out;
  }
  /** Add model and start details once, when the helper is done; every read is bounded and fail-soft. */
  private enrich(sample:ClaudeSubagentUsage):ClaudeSubagentUsage {
    const out:ClaudeSubagentUsage={...sample};
    const streamModel=this.models.get(sample.toolUseId);
    let agentId=this.agentIds.get(sample.toolUseId);
    let meta:ClaudeSubagentMeta|undefined;
    let transcriptModel:string|undefined;
    try {
      const location=typeof this.location==='function' ? this.location() : this.location;
      if (location) {
        const found=(agentId ? locateClaudeSubagent(location,{agentId}) : undefined)
          ?? locateClaudeSubagent(location,{toolUseId:sample.toolUseId});
        if (found) {
          agentId=found.agentId;meta=found.meta;
          if (!streamModel) transcriptModel=readClaudeSubagentTranscriptModel(location,{agentId});
          const whole=sumClaudeSubagentTranscriptUsage(location,{agentId});
          if (whole) {
            const before=this.counted.get(agentId);
            const usage=before ? transcriptUsageSince(whole,before) : whole;
            remember(this.counted,agentId,whole);
            out.transcriptUsage={
              inputTokens:usage.inputTokens,
              outputTokens:usage.outputTokens,
              cacheReadTokens:usage.cacheReadTokens,
              cacheWriteTokens:usage.cacheWriteTokens,
              cacheWrite5mTokens:usage.cacheWrite5mTokens,
              cacheWrite1hTokens:usage.cacheWrite1hTokens,
            };
            const model=streamModel ?? transcriptModel ?? meta?.requestedModel;
            if (model && whole.models.length>0) {
              const cost=computeProviderTokenCost('claude',model,{
                inputTokens:usage.inputTokens,
                outputTokens:usage.outputTokens,
                cacheReadTokens:usage.cacheReadTokens,
                cacheWriteTokens:usage.cacheWriteTokens,
                cacheWrite5mTokens:usage.cacheWrite5mTokens,
                cacheWrite1hTokens:usage.cacheWrite1hTokens,
              });
              if (cost!==undefined) out.transcriptCost=cost;
            }
          }
        }
      }
    } catch { /* telemetry must never break the turn */ }
    const model=streamModel ?? transcriptModel ?? meta?.requestedModel;
    if (model) {
      out.model=model;
      out.modelSource=streamModel ? 'stream' : transcriptModel ? 'transcript' : 'requested';
    }
    if (meta) {
      if (meta.agentType) out.agentType=meta.agentType;
      if (meta.isFork!==undefined) out.fork=meta.isFork;
      if (meta.spawnDepth!==undefined) out.depth=meta.spawnDepth;
      if (meta.requestShape) out.mode=meta.requestShape;
    }
    return out;
  }
  private finish(id:string):void {
    const timer=this.timers.get(id);
    if (timer) {clearTimeout(timer);this.timers.delete(id);}
    this.samples.delete(id);this.finished.add(id);this.models.delete(id);this.agentIds.delete(id);
    for (const [task,tool] of this.ids) if (tool===id) {this.finished.add(task);this.ids.delete(task);}
    while (this.finished.size>10000) this.finished.delete(this.finished.values().next().value!);
  }
}
interface Host {emit(event:string,...args:unknown[]):boolean}
const trackers=new WeakMap<Host,ClaudeSubagentUsageTracker>();
const nativeHelpers = new WeakMap<Host, ClaudeNativeHelpers>();
function updateNativeHelpers(host: Host, observe: (helpers: ClaudeNativeHelpers) => void): void {
  let helpers = nativeHelpers.get(host);
  if (!helpers) { helpers = new ClaudeNativeHelpers(); nativeHelpers.set(host, helpers); }
  const before = helpers.summary.running;
  observe(helpers);
  if (before !== helpers.summary.running) host.emit('native_helpers', helpers.summary);
}
function tracker(host:Host):ClaudeSubagentUsageTracker {
  let value=trackers.get(host);
  if (!value) {value=new ClaudeSubagentUsageTracker({onFinal:sample=>host.emit('subagent_usage',sample)});trackers.set(host,value);}
  return value;
}
/** Expose the per-host tracker so a stop reporter can snapshot in-flight helpers. */
export function getClaudeSubagentTracker(host:Host):ClaudeSubagentUsageTracker {
  return tracker(host);
}
/** `location` names where the CLI keeps this session's helper files; pass it with every system frame (the session id can change). */
export function observeClaudeSubagentUsage(host:Host,message:unknown,location?:ClaudeTranscriptLocationSource):void {
  updateNativeHelpers(host, helpers => helpers.observe(message));
  const state=tracker(host);
  if (location!==undefined) state.setLocation(location);
  const sample=state.observe(message);if (sample) host.emit('subagent_usage',sample);
}
/** Call for every assistant frame; only frames tagged with a helper's tool call are kept. */
export function observeClaudeSubagentModel(host:Host,message:unknown):void {
  tracker(host).observeAssistant(message);
}
export function flushClaudeSubagentUsage(host:Host):void {
  updateNativeHelpers(host, helpers => helpers.finishTurn());
  for (const sample of tracker(host).flush()) host.emit('subagent_usage',sample);
}
